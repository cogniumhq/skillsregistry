# Flow: upstream revoked body — local read + write-through guard

> **Status:** TA-1..TA-5 are `it.fails` ratchets in this PR (defect filed
> alongside, see below). TA-6 is `needs-runner-wiring`. The local-row half of
> the revoked guard landed in #284 (`revoked-read-guard.md`); this design
> covers the other half of the same read path that #284 did not touch.

## Flow diagram

```mermaid
sequenceDiagram
  participant Client as REST / MCP client
  participant Route as GET /v1/skills/:id<br/>(apps/local/src/routes/public.ts)
  participant Lookup as McpSkillLookup<br/>(apps/local/src/mcp/skill-lookup.ts)
  participant Client2 as SkillsClient.getSkill<br/>(apps/local/src/skills/skills-client.ts)
  participant DB as Local skills table
  participant Up as UpstreamClient.getSkill<br/>(GET /v1/skills/:id on mothership)

  Client->>Route: GET skill
  Route->>Client2: getSkill(id)
  Client2->>DB: loadLocal(id | slug | mothership_skill_id), LIMIT 1 newest
  alt local hit, status='revoked'
    Client2-->>Route: throws UpstreamError('not_found') (guard #284)
    Route-->>Client: 404 not_found
  else local hit, servable status
    Client2-->>Route: { source:'local', skill: formatSkillDetail(row) }
  else local miss
    Client2->>Up: getSkill(id)
    Up-->>Client2: upstream body verbatim (status from sr detail)
    Note over Client2: NO revoked check on this branch today (TA-1/TA-2)
    Client2->>DB: writeThrough(body) — INSERT status='published' (TA-3)
    Note over Client2: write-through hardcodes 'published' regardless<br/>of body.status, and ON CONFLICT refreshes trust only (TA-4)
    Client2-->>Route: { source:'upstream', skill: upstreamBody }
    Route-->>Client: 200 with the upstream body verbatim
  end
  Client->>Lookup: MCP get_skill / get_trust_breakdown
  Lookup->>Client2: getSkillBySlug(slug, tenantId) -> getSkill(slug)
  Note over Lookup: only UpstreamError('not_found') collapses to {found:false};<br/>a served revoked body flows to the tool verbatim (TA-5)
```

## Cross-repo & trust boundaries

| Piece | Producer / owner | File |
|-------|-----------------|------|
| Mothership skill detail (`status`, `revokedReason`, remediation) | hosted registry `cogniumhq/sr` | `sr/src/skills/get-skill.ts` (`getSkillBySlug` → `mapSkillRowToDetail`, `status: row.status`); `sr/src/routes/skills.ts` (detail route serves gated row 200) |
| Public-host presentation of revoked/vulnerable | `cogniumhq/sr` | `sr/src/presentation/public-listing.ts` (`WITHHELD_STATUSES = {vulnerable, revoked}` → `status:'withheld'` on public hostnames only; internal origin byte-identical) |
| Wire contract for the detail body | `@skillsregistry/contracts` (this repo) | `packages/contracts/src/responses.ts` (`SkillDetailSchema`, `status: z.string()`) |
| Upstream fetch (no status semantics) | this repo | `apps/local/src/upstream-client/client.ts` (`getSkill` → `call('GET', /v1/skills/:id)`, returns `unknown` verbatim) |
| Local-first read + revoked guard (local rows) | this repo | `apps/local/src/skills/skills-client.ts` (`getSkill`: local revoked → `not_found`, #284) |
| Write-through cache | this repo | `apps/local/src/skills/skills-client.ts` (`writeThrough`: INSERT `'published'`, `ON CONFLICT (slug, version)` refreshes mothership id/url + trust only) |
| REST edge | this repo | `apps/local/src/routes/public.ts` (`GET /v1/skills/:id` → `result.skill` 200 verbatim) |
| MCP edge | this repo (`@skillsregistry/mcp` + local adapter) | `apps/local/src/mcp/skill-lookup.ts` (`McpSkillLookup`: only `not_found` → `{found:false}`); `packages/mcp/src/tools/get-skill.ts`, `get-trust-breakdown.ts` |

Trust boundary: the mothership is authoritative for a remote row's
`status`; the local node must not serve a body the mothership itself marks
`revoked` as if it were a normal 200, and must not launder that body into
its own cache as `status='published'`. The local-row guard (#284) already
embodies that rule for locally-held rows ("Revoked rows are not servable
(matches search's `BLOCKED_STATUSES`)", `skills-client.ts` `getSkill`
comment). The upstream-miss branch breaks the same rule in two places:
(1) the body is returned to REST/MCP callers verbatim with no status check,
and (2) `writeThrough` ignores `body.status` entirely and caches the row as
`published` — so a mothership-revoked skill becomes a *locally published*
skill that search (`BLOCKED_STATUSES` excludes `revoked`/`draft`/`degraded`,
not `published`) will happily return. That is the read/write-through
resurrection named as ranked risk 2 in `revoked-read-guard.md`, left
unpinned there.

Nuance verified from both sides: on the **public** mothership host the
detail body arrives with `status:'withheld'` (not `'revoked'`) plus a
`listing` object (`sr/src/presentation/public-listing.ts`). A local node
configured against the public host therefore cannot rely on the literal
string `'revoked'` alone; the fix must decide (maintainer call) whether
`withheld` + `listing.state==='withheld'` also reads as not-found locally.
These pins assert the internal-origin contract first (`status==='revoked'`
→ not servable, never cached as published); the `withheld` shape is listed
as TA-2b in the backlog below rather than pinned to a guess.

## E2E harness design

| Level | Execution | Fixtures |
|-------|-----------|----------|
| L1 | `formatSkillDetail(row)` already pinned (`revoked-read-guard.md` TA-2) — not duplicated | row factory in `revoked-read-guard.test.ts` |
| L2 | `SkillsClient.getSkill` with programmable fake `Pool` (local miss → upstream body → optional write-through INSERT) + `McpSkillLookup` over a stubbed `SkillsClient` + Hono `GET /v1/skills/:id` (`createApp`) — all hermetic, no Postgres, no network | hand-rolled `pool.query` queues mirroring `skills-client.test.ts` (`makePool`/`makeUpstream`); upstream bodies are plain objects with the `SkillDetailSchema` field names (`status`, `slug`, `version`, `source`, `executionLayer`, …) |
| L3 | Full Hono REST + live `POST /mcp` against a container Postgres seeded with a mothership-revoked row and a local node pointed at a stub mothership | `needs-runner-wiring`: no seeded revoked row / stub-mothership container job in CI today |

Mocks: fake `UpstreamClient.getSkill` resolving a body whose
`status === 'revoked'` (the exact shape `sr` `mapSkillRowToDetail` emits
on the internal origin). Assert thrown `UpstreamError.code`,
`{ found: false }`, HTTP status + envelope, and the recorded write-through
SQL/params — never only "does not throw". `it.fails` is the ratchet: each
case turns green the moment the product guard lands, and keeps the suite
green until then without weakening the assertion (same pattern as
`revoked-read-guard.md` before #284 and `dead-code-sync-wire`).

Exit codes: none added (library assertions under the existing Vitest
projects; no new scripts).

## Ranked risks

1. **Upstream revoked body served 200 (REST + MCP).** On a local miss the
   mothership body is returned verbatim, so a skill the mothership has
   revoked reads as a normal skill on `GET /v1/skills/:id` and through MCP
   `get_skill` / `get_trust_breakdown`. Search excludes it; the direct read
   resurrects it — the exact divergence #284 closed for local rows.
2. **Write-through launders revoked → published.** `writeThrough` INSERTs
   `status='published'` unconditionally and `ON CONFLICT` never demotes an
   existing row. Even if risk 1 were fixed at the response edge only, the
   cache write would still mint a locally-published row that search then
   serves. The guard must cover both the response and the cache write.
3. **MCP amplification.** `McpSkillLookup` collapses only
   `UpstreamError('not_found')` to `{found:false}`; a served revoked body
   stamps `resolvedSkillId` and returns the full detail (including
   `skillMd`) to agents, and `get_trust_breakdown` surfaces its trust slice
   — so the REST gap is automatically an agent-facing gap.
4. **Soft-state over-block (guard must stay narrow).** `deprecated` stays
   servable (pinned, `revoked-read-guard.md` TA-3). The upstream guard must
   fire on hard `revoked` only (plus the maintainer-decided `withheld`
   public-host shape), never on `deprecated`/`archived`/`vulnerable`
   incidentally.
5. **Existing-row resurrection via refresh.** A row cached while servable,
   later revoked on the mothership, is refreshed by `ON CONFLICT` trust
   updates without a status demotion; the next local read then serves the
   stale `published` row. Needs the same status-aware refresh (or a
   read-side re-check) — pinned as the conflict-path half of TA-3/TA-4.

## Test Case table

| ID | Title | Risk | Level | Preconditions | Input | Expected assertion | Status |
|----|-------|------|-------|---------------|-------|-------------------|--------|
| TA-upstream-revoked-write-through-1 | Upstream `revoked` body on local miss reads as `not_found`, never served | 1 | L2-hermetic-e2e | Fake pool: `loadLocal` miss (`rowCount:0`); stub upstream resolves a `SkillDetail` body with `status:'revoked'` | `SkillsClient.getSkill('evil-tool')` | Rejects `UpstreamError` `code==='not_found'` naming the id; no `{source:'upstream'}` result | implemented @`apps/local/src/skills/upstream-revoked-write-through.test.ts` (`it.fails`, defect cogniumhq/skillsregistry#307) |
| TA-upstream-revoked-write-through-2 | REST `GET /v1/skills/:id` maps upstream-revoked to 404 `not_found` (no 200 body leak) | 1, 3 | L2-hermetic-e2e | Real `SkillsClient` (miss + revoked upstream body) wired through `createApp` | `GET /v1/skills/evil-tool` | `404`; body `{error:{code:'not_found',…}}`; response does not contain the upstream `skillMd`/detail fields | implemented @same (`it.fails`) |
| TA-upstream-revoked-write-through-3 | Write-through never caches a revoked body as `published` | 2, 5 | L2-hermetic-e2e | Local miss; upstream revoked body with cacheable fields (`slug`/`name`/`version`/`source`/`executionLayer`) | `getSkill('evil-tool')` | No INSERT … `'published'` for the revoked slug/version (either no write-through at all, or a write preserving `status='revoked'` — the pin asserts the published INSERT does not happen) | implemented @same (`it.fails`) |
| TA-upstream-revoked-write-through-4 | MCP `get_skill` maps upstream-revoked to tool not-found (no `resolvedSkillId`) | 3 | L2-hermetic-e2e | `McpSkillLookup` over the real `SkillsClient` (miss + revoked upstream); `getSkillTool.handler` | `getSkillBySlug('evil-tool','t1')` then handler `{slug:'evil-tool'}` | Lookup `{found:false}`; tool `{value:{error:'Skill not found',slug}, isError:true}`, no `resolvedSkillId` | implemented @same (`it.fails`) |
| TA-upstream-revoked-write-through-5 | Control: upstream servable body still served + cached as before | 4 | L2-hermetic-e2e | Local miss; upstream body `status:'published'` (and a `deprecated` variant) | `getSkill('demo')` | Resolves `{source:'upstream'}` with the body verbatim; write-through INSERT runs | implemented @same (plain passing controls — guard narrowness) |
| TA-upstream-revoked-write-through-6 | Public-host `withheld` shape + L3 container E2E | 1, 2, 5 | L3-browser-or-live-e2e | Stub mothership emitting `presentForPublicHost` shape (`status:'withheld'`, `listing.state:'withheld'`); container Postgres | REST + MCP reads of the revoked slug | Same not-found outcome as TA-1/TA-2/TA-4 on the public-host shape; nothing cached as published | needs-runner-wiring (maintainer decides `withheld` equivalence; container job is outside Q1) |

Existing coverage (not duplicated): local-row revoked guard
`apps/local/src/skills/revoked-read-guard.test.ts` (TA-1..TA-3 there);
MCP not-found envelope over a stubbed client
`apps/local/src/mcp/revoked-read-guard.test.ts` +
`packages/mcp/src/tools/get-skill-revoked.test.ts`; write-through happy
path / missing-fields / cache-error behaviour
`apps/local/src/skills/skills-client.test.ts` (`falls back to upstream…`,
`does not fail the response when the write-through cache errors`, …);
search `BLOCKED_STATUSES` exclusion
`packages/domain/src/providers/pgvector-search.test.ts`.

## Runner/CI wiring notes

No new dependencies, configs, or workflows. The suite runs under the
existing `@skillsregistry/local` Vitest project:
`pnpm exec vitest run apps/local/src/skills/upstream-revoked-write-through.test.ts`
(root `pnpm test` in CI). The five `it.fails` pins flip to plain `it` when
the product fix lands (guard the upstream branch in `getSkill` + make
`writeThrough` status-aware in `apps/local/src/skills/skills-client.ts` —
product code, outside QE scope). TA-6 needs a maintainer: decide whether
the public-host `withheld` shape is equivalent to `revoked` for local
reads, and add a container-Postgres + stub-mothership job if that
equivalence must be proven live.
