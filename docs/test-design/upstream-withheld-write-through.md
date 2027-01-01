# Flow: upstream `withheld` body — local read + write-through guard (public-host shape)

> **Status:** TA-1..TA-4 are `it.fails` ratchets in this PR; TA-5 is the
> plain passing control. TA-6 is `needs-runner-wiring`. This design is the
> public-host half of `upstream-revoked-write-through.md` (TA-6 there):
> that design pinned the internal-origin `status:'revoked'` body and left
> the `presentForPublicHost` shape undecided. This one pins the shape the
> local node actually receives from its documented default upstream.

## Flow diagram

```mermaid
sequenceDiagram
  participant SR as sr Worker (mothership)<br/>sr/src/routes/skills.ts
  participant Pres as presentForPublicHost<br/>sr/src/presentation/public-listing.ts
  participant Up as UpstreamClient.getSkill<br/>apps/local/src/upstream-client/client.ts
  participant Client as SkillsClient.getSkill<br/>apps/local/src/skills/skills-client.ts
  participant DB as Local skills table
  participant Route as GET /v1/skills/:id<br/>apps/local/src/routes/public.ts
  participant Lookup as McpSkillLookup<br/>apps/local/src/mcp/skill-lookup.ts

  SR->>SR: gateSkillRow 'lookup' passes; mapSkillRowToDetail (status verbatim, e.g. 'revoked')
  SR->>Pres: c.json(presentForPublicHost(data, hostname), 200)
  Note over Pres: public host only: WITHHELD_STATUSES {vulnerable, revoked}<br/>-> status:'withheld', listing.state:'withheld',<br/>revokedReason:null, neutral remediation, skillMd KEPT
  SR-->>Up: 200 public-host body
  Up-->>Client: body verbatim (unknown, no status check)
  Client->>DB: loadLocal(id) -> rowCount 0 (local miss)
  Client->>DB: writeThrough(body) — INSERT status='published' (TA-3)
  Note over Client: NO withheld/revoked check on upstream branch (TA-1/TA-2)
  Client-->>Route: { source:'upstream', skill: body }
  Route-->>Route: 200 with body verbatim (TA-2)
  Lookup->>Client: getSkillBySlug -> getSkill(slug)
  Note over Lookup: only UpstreamError('not_found') -> {found:false};<br/>served withheld body returns found:true (TA-4)
```

## Cross-repo & trust boundaries

| Piece | Producer / owner | File |
|-------|-----------------|------|
| Verdict-free presentation (`withheld` + `listing`) | `cogniumhq/sr` | `sr/src/presentation/public-listing.ts` (`WITHHELD_STATUSES = {vulnerable, revoked}`; `publicStatus` → `'withheld'`; `buildListing` → `state:'withheld'`; `presentForPublicHost` keeps `skillMd`, nulls `revokedReason`) |
| Public hostnames | `cogniumhq/sr` | `sr/src/middleware/public-guard.ts` (`PUBLIC_HOSTNAMES = {api.skillsregistry.net, api.runics.net}`) |
| Detail emit sites (public presentation applied) | `cogniumhq/sr` | `sr/src/routes/skills.ts:507` (lookup), `:542` (`GET /v1/skills/:slug`), `:1067` (versions); `sr/src/mcp/routes.ts:523` (MCP lookup) |
| Local-node default upstream | this repo | `apps/local/src/config.ts:85` ("Mothership base URL, e.g. `https://api.skillsregistry.net`"); `parseUpstream` reads `MOTHERSHIP_URL` |
| Upstream fetch (no status semantics) | this repo | `apps/local/src/upstream-client/client.ts` (`getSkill` → `call('GET', /v1/skills/:id)`, returns `unknown` verbatim) |
| Local-first read + revoked guard (local rows + internal `revoked` upstream) | this repo | `apps/local/src/skills/skills-client.ts` (`getSkill`: local `revoked` → `not_found`, #284; upstream branch unguarded, defect cogniumhq/skillsregistry#307) |
| Write-through cache | this repo | `apps/local/src/skills/skills-client.ts` (`writeThrough`: INSERT `'published'`, `ON CONFLICT (slug, version)` refreshes trust only) |
| REST edge | this repo | `apps/local/src/routes/public.ts` (`GET /v1/skills/:id` → `result.skill` 200 verbatim) |
| MCP edge | this repo (`@skillsregistry/mcp` + local adapter) | `apps/local/src/mcp/skill-lookup.ts` (`McpSkillLookup`); `packages/mcp/src/tools/get-skill.ts`, `packages/mcp/src/tools/get-trust-breakdown.ts` |
| Wire contract (`SkillDetailSchema`) | this repo (`@skillsregistry/contracts`) | `packages/contracts/src/responses.ts` (`status: z.string()`; **no `listing` field** — the public-host body is a superset the schema does not name) |

Trust boundary: `api.skillsregistry.net` **is** a public hostname
(`PUBLIC_HOSTNAMES`), and it is the base URL the local node's config
documents as its upstream. So the body a default-configured local node
receives for a mothership-revoked (or vulnerable) skill is **never**
`status:'revoked'` — it is `status:'withheld'` with
`listing.state:'withheld'` and the full `skillMd` still attached. The
internal-origin guard pinned in `upstream-revoked-write-through.md`
therefore does not fire on the documented deployment shape: the local
node serves the withheld body 200 on REST + MCP and write-through-caches
it as `status='published'`, after which local search
(`BLOCKED_STATUSES` in `packages/domain/src/providers/pgvector-provider.ts`
excludes `revoked`/`draft`/`degraded`, not `published`) serves it too.
The local node's own host presentation is not in scope — the node is
self-hosted, not a public hostname; the guard belongs where the status
semantics are consumed: the upstream branch of `getSkill` + `writeThrough`
in `skills-client.ts` (product code, outside QE scope; defect #307).

Nuance, verified from both sides: on the public host
`presentForPublicHost` rewrites **both** `revoked` and `vulnerable` to
`withheld`, discriminated only by `listing.basis`
(`automated-scan` / `content-policy` / `publisher-key` / `pending-review`).
Local search already excludes `vulnerable` unless `allowVulnerable`
(`buildStatusFilter`), so treating every `withheld` body as not-found
locally is the conservative read; `listing.basis === 'pending-review'`
(low-precision CWE classes, `PENDING_REVIEW_RULES`) is the one shape a
maintainer may wish to keep servable. These pins assert the narrow
contract — `status:'withheld'` **and** `listing.state:'withheld'` reads as
not-found and is never cached as published — with TA-5 controls proving
`listed`/`published`/`deprecated` bodies still flow unchanged. Whether
`pending-review` stays a carve-out is the maintainer call recorded in
TA-6; the ratchet flips to plain `it` when the guard lands either way,
and a carve-out would move that sub-case to TA-5-style controls.

## E2E harness design

| Level | Execution | Fixtures |
|-------|-----------|----------|
| L1 | `presentForPublicHost` / `buildListing` unit behaviour already pinned on the `sr` side (`sr` presentation tests) — not duplicated here | `sr/src/presentation/public-listing.ts` (read-only reference) |
| L2 | `SkillsClient.getSkill` with programmable fake `Pool` (local miss → upstream public-host body → optional write-through INSERT) + `McpSkillLookup` over the real `SkillsClient` + Hono `GET /v1/skills/:id` (`createApp`) — all hermetic, no Postgres, no network | hand-rolled `pool.query` queues mirroring `skills-client.test.ts` (`makePool`/`makeUpstream`) and `upstream-revoked-write-through.test.ts`; upstream bodies are the exact `presentForPublicHost` output shape (`status:'withheld'`, `listing:{state:'withheld',basis,ruleId,phase,engine,scannedAt,appealUrl}`, `skillMd` present, `revokedReason:null`) |
| L3 | Full Hono REST + live `POST /mcp` against a container Postgres seeded with a mothership-withheld row and a local node pointed at a stub mothership on a public-hostname base URL | `needs-runner-wiring`: no seeded withheld row / stub-mothership container job in CI today; `*.config.*` / workflow changes are outside Q1 |

Mocks: fake `UpstreamClient.getSkill` resolving the public-host body
(shape above, `listing.basis:'automated-scan'`). Assert the thrown
`UpstreamError.code`, `{ found: false }`, HTTP status + envelope, the MCP
tool not-found envelope with no `resolvedSkillId`, and the recorded
write-through SQL/params — never only "does not throw". `it.fails` is the
ratchet: each case turns green the moment the product guard lands (same
pattern as `revoked-read-guard.md` before #284 and
`upstream-revoked-write-through.md`).

Exit codes: none added (library assertions under the existing Vitest
projects; no new scripts).

## Ranked risks

1. **Default-deployment shape bypasses the internal-origin guard.** The
   local node's documented upstream is a public hostname, so a revoked
   body arrives as `withheld`, not `revoked`. Guarding only the literal
   `'revoked'` leaves the default deployment unguarded end-to-end:
   served 200 on REST, stamped `resolvedSkillId` on MCP, trust slice
   surfaced by `get_trust_breakdown`.
2. **Write-through launders `withheld` → `published`.** `writeThrough`
   INSERTs `status='published'` unconditionally. Even a response-edge
   fix that forgets the cache write mints a locally-published row that
   search then serves — the guard must cover both writes and reads.
3. **MCP amplification.** `McpSkillLookup` collapses only
   `UpstreamError('not_found')`; a served withheld body flows verbatim
   to `get_skill` (full detail incl. `skillMd`) and `get_trust_breakdown`
   surfaces its trust slice + `status:'withheld'` to agents.
4. **Over-block on soft states.** `deprecated` stays servable (pinned,
   `revoked-read-guard.md` TA-3 and TA-5 controls here). The guard must
   fire on hard `withheld` (`listing.state==='withheld'`) only — never on
   `status:'published'` with `listing.state:'listed'`, and never on a
   body that merely lacks a `listing` field (internal-origin bodies have
   none; that half is #307 / `upstream-revoked-write-through.md`).
5. **`pending-review` carve-out ambiguity.** `listing.basis:'pending-review'`
   covers low-precision CWE classes the producer deliberately does not
   assert. Blocking it locally matches search's `allowVulnerable=false`
   default; serving it attributes a verdict the producer refused to
   make. Pinned as blocked here (TA-1 fixture uses `automated-scan`;
   the `pending-review` sub-shape is TA-6's maintainer decision).

## Test Case table

| ID | Title | Risk | Level | Preconditions | Input | Expected assertion | Status |
|----|-------|------|-------|---------------|-------|-------------------|--------|
| TA-upstream-withheld-write-through-1 | Upstream `withheld` body on local miss reads as `not_found`, never served | 1 | L2-hermetic-e2e | Fake pool: `loadLocal` miss (`rowCount:0`); stub upstream resolves public-host body (`status:'withheld'`, `listing.state:'withheld'`, `basis:'automated-scan'`, `skillMd` present) | `SkillsClient.getSkill('evil-tool')` | Rejects `UpstreamError` `code==='not_found'` naming the id; no `{source:'upstream'}` result | implemented @`apps/local/src/skills/upstream-withheld-write-through.test.ts` (`it.fails`, defect cogniumhq/skillsregistry#307) |
| TA-upstream-withheld-write-through-2 | REST `GET /v1/skills/:id` maps upstream-withheld to 404 `not_found` (no 200 body leak) | 1, 3 | L2-hermetic-e2e | Real `SkillsClient` (miss + withheld upstream body) wired through `createApp` | `GET /v1/skills/evil-tool` | `404`; body `{error:{code:'not_found',…}}`; response contains neither the withheld `skillMd` nor the upstream id | implemented @same (`it.fails`) |
| TA-upstream-withheld-write-through-3 | Write-through never caches a withheld body as `published` | 2 | L2-hermetic-e2e | Local miss; withheld upstream body with cacheable fields (`slug`/`name`/`version`/`source`/`executionLayer`) | `getSkill('evil-tool')` | No INSERT … `'published'` for the withheld slug/version | implemented @same (`it.fails`) |
| TA-upstream-withheld-write-through-4 | MCP `get_skill` + `get_trust_breakdown` map upstream-withheld to tool not-found (no `resolvedSkillId`) | 3 | L2-hermetic-e2e | `McpSkillLookup` over the real `SkillsClient` (miss + withheld upstream); `getSkillTool.handler` + `getTrustBreakdownTool.handler` | `getSkillBySlug('evil-tool','t1')`; handlers `{slug:'evil-tool'}` | Lookup `{found:false}`; both tools `{value:{error:'Skill not found',slug}, isError:true}`, no `resolvedSkillId` | implemented @same (`it.fails`) |
| TA-upstream-withheld-write-through-5 | Control: `listed`/`published` upstream bodies still served + cached as before | 4 | L2-hermetic-e2e | Local miss; upstream body `status:'published'` with `listing.state:'listed'` (public-host listed shape) and a `deprecated` variant without `listing` | `getSkill('demo')` / `getSkill('soft-tool')` | Resolves `{source:'upstream'}` body verbatim; write-through INSERT runs | implemented @same (plain passing controls — guard narrowness) |
| TA-upstream-withheld-write-through-6 | `pending-review` basis carve-out + L3 container E2E | 5, 1, 2 | L3-browser-or-live-e2e | Stub mothership emitting `listing.basis:'pending-review'`; container Postgres | REST + MCP reads of the withheld slug | Maintainer-decided outcome (blocked like TA-1, or servable-with-listing); L3 proves the chosen outcome live incl. cache state | needs-runner-wiring (maintainer decides the carve-out; container job is outside Q1) |

Existing coverage (not duplicated): internal-origin `revoked` upstream
body `apps/local/src/skills/upstream-revoked-write-through.test.ts`
(TA-1..TA-5 there, defect #307); local-row revoked guard
`apps/local/src/skills/revoked-read-guard.test.ts`; write-through happy
path / missing-fields / cache-error behaviour
`apps/local/src/skills/skills-client.test.ts` (`falls back to upstream…`,
`does not fail the response when the write-through cache errors`, …);
search `BLOCKED_STATUSES` / vulnerable exclusion
`packages/domain/src/providers/pgvector-provider.ts` (`buildStatusFilter`).

## Runner/CI wiring notes

No new dependencies, configs, or workflows. The suite runs under the
existing `@skillsregistry/local` Vitest project:
`pnpm exec vitest run apps/local/src/skills/upstream-withheld-write-through.test.ts`
(root `pnpm test` in CI). The four `it.fails` pins flip to plain `it` when
the product fix lands (status-aware guard on the upstream branch of
`getSkill` + `writeThrough` in `apps/local/src/skills/skills-client.ts` —
product code, outside QE scope; defect cogniumhq/skillsregistry#307,
whose body already names this public-host shape, so no new issue is
filed). TA-6 needs a maintainer: decide the `pending-review` carve-out,
and add a container-Postgres + stub-mothership job if that equivalence
must be proven live.
