# Flow: search trust-floor wire (minTrust / allowVulnerable / visibility)

> **Status:** #293 is fixed. TA-1..TA-5 are plain tests. The analysis below describes the code as it was before the fix. The fix also covers two paths this design did not list: the response-cache key (`confidence-gate.ts`) ignored both values, and the composition part search (`composition-detector.ts`) rebuilt its filters without them.

## Flow diagram

```mermaid
sequenceDiagram
  participant Contract as SearchRequestSchema<br/>(packages/contracts/src/upstream.ts)
  participant REST as GET /v1/search<br/>(apps/local/src/routes/public.ts)
  participant Svc as SearchService<br/>(apps/local/src/search/search-service.ts)
  participant MCP as search_skills tool<br/>(packages/mcp/src/tools/search-skills.ts)
  participant GW as McpSearchGateway<br/>(apps/local/src/mcp/search-gateway.ts)
  participant Pool as sr Worker binding<br/>(Cortex service binding https://skillsregistry/…)
  participant Gate as ConfidenceGate<br/>(packages/domain/src/intelligence/confidence-gate.ts)
  participant Prov as PgVectorProvider<br/>(packages/domain/src/providers/pgvector-provider.ts)
  participant DB as skills table

  REST->>Svc: SearchOptions { tenantId, appetite, limit, tags, … }
  Note over REST,Svc: minTrust / allowVulnerable validated, then forwarded (TA-1/TA-2)
  Svc->>Gate: findSkill(query, tenantId, FindSkillOptions, afterResponse)
  Note over Svc,Gate: gateOptions carries both fields (TA-3)
  MCP->>GW: findSkill(query, tenantId, FindSkillOptions)
  Note over MCP,GW: handler forwards both; unknown visibility is INVALID_PARAMS (TA-4/TA-5)
  GW-->>Gate: pass-through by reference (apps/local/src/mcp/search-gateway.ts)
  Gate->>Prov: SearchFilters { minTrustScore: minTrust ?? appetiteToTrustThreshold(appetite), allowVulnerable: allowVulnerable ?? appetiteToAllowVulnerable(appetite) }
  Prov->>DB: s.trust_score >= $n (when minTrustScore set); vulnerable excluded unless allowVulnerable; visibility band scoped to tenant
```

## Cross-repo & trust boundaries

| Piece | Producer / owner | File |
|-------|-----------------|------|
| `SearchRequestSchema` — `minTrust` (0..1, overrides appetite), `allowVulnerable` (overrides appetite-derived default), `tenantId`, `limit` 1..50 | `@skillsregistry/contracts` (this repo); mothership inline schema mirrors it | `packages/contracts/src/upstream.ts` |
| Domain override semantics — explicit `minTrust` wins over `appetiteToTrustThreshold`; explicit `allowVulnerable` wins over `appetiteToAllowVulnerable` | `@skillsregistry/domain` (this repo) | `packages/domain/src/intelligence/confidence-gate.ts` (`FindSkillOptions`, `findSkill` filter build); `packages/domain/src/types.ts` (`APPETITES`, appetite maps) |
| SQL application — `trust_score >= $n`, vulnerable/contains-vulnerable exclusion, 4-band visibility scoping (`public` or caller's `tenant_id`; `unlisted` never enumerated) | `@skillsregistry/domain` provider | `packages/domain/src/providers/pgvector-provider.ts` (`vectorSearch`, `fullTextSearch`, `buildStatusFilter`) |
| REST edge (local node) | this repo, `apps/local` | `apps/local/src/routes/public.ts` (`GET /search` param parsing); `apps/local/src/search/search-service.ts` (`SearchOptions`, `search()` gateOptions) |
| MCP edge + gateway | `@skillsregistry/mcp` (this repo) → `apps/local` gateway → gate; same tool binds to the `sr` Worker (`src/mcp/routes.ts`) | `packages/mcp/src/tools/search-skills.ts`; `apps/local/src/mcp/search-gateway.ts` |
| Sibling consumer (hosted Worker) | `cogniumhq/sr` — `findSkill(query, tenantId, opts)` behind the same MCP tool; `docs/test-design/ARCHITECTURE.md` in `sr` lists this contract | `sr` `src/mcp/routes.ts` + `tests/mcp/search-skills.test.ts` (read-only reference; not cloned this run) |

Trust boundary: `minTrust`/`allowVulnerable` are **caller intent**, not tenant data. The tenant boundary (`X-Tenant-Id` → `tenantId`, visibility scoping) is enforced in the provider SQL; the trust floor is enforced by the gate/provider once the value actually arrives. The defect is that the value never arrives: both edges accept the query/tool call, return 200/results, and silently apply the appetite default (`balanced` → floor `0.5`, `allowVulnerable=true`). A caller who asked for `minTrust=0.9` + `allowVulnerable=false` gets a *less* strict answer with no error signal — the X6 silent-drop shape the contracts package already documents for snake_case drift. A second, smaller hole on the MCP edge: `visibility` is forwarded as a bare cast, so an unknown band reaches SQL as a parameter binding (empty result, no validation error), while the REST edge rejects unknown bands `400` and appetite rejects `INVALID_PARAMS` on both edges (#96).

Snake_case note (out of scope, recorded): the REST edge reads `runtime_env` (snake) while the Wire contract field is `runtimeEnv` (camel, POST `/v1/search` body shape) — the GET query surface is a separate, documented shape in `public.test.ts`; TA cases here pin only the trust-floor fields named in the contract comment (`{ query, appetite, minTrust, allowVulnerable, tenantId, limit }`), not a rename.

## E2E harness design

| Level | Execution | Fixtures / mocks | Exit |
|-------|-----------|------------------|------|
| L1 | Domain gate override logic (existing) | `packages/domain/src/intelligence/confidence-gate.test.ts` — "explicit minTrust into SearchFilters, overriding appetite" etc. Proves the *consumer* side already works; this run pins the *producer* edges. | vitest green today |
| L2 | REST: full Hono `createApp(...).request('/v1/search?…')` with stub `SearchService` (mirrors `routes/public.test.ts`); SearchService seam: real `SearchService` over stub gate; MCP: `searchSkillsTool.handler(args, ctx)` over stub `SearchGatewayPort` (mirrors `packages/mcp/src/tools/search-skills.test.ts`) | No Postgres, no network, no embedder. Assertions on the exact options object crossing each seam. | Plain `it` since the #293 fix (revoked-read-guard precedent, #277/#284) |
| L3 | Container Postgres seeded with one below-floor and one vulnerable-tagged skill; `GET /v1/search?q=…&minTrust=0.9&allowVulnerable=false` + MCP `tools/call search_skills` assert neither row returns | `needs-runner-wiring`: no seeded trust/vulnerable rows and no container DB in unit CI; needs a compose/airgap job (maintainer). SQL predicates themselves are covered at L1 by `packages/domain/src/providers/pgvector-search.test.ts` (`allowVulnerable`, `minTrustScore`). | blueprint only |

Runner: existing Vitest projects (`apps/local`, `@skillsregistry/mcp`) via root `pnpm test` / `pnpm exec vitest run <file>` — no new dependencies, configs, or workflows (Q1). The `sr` Worker side of TA-4/TA-5 should gain matching cases in `sr/tests/mcp/search-skills.test.ts` when product fixes the shared `@skillsregistry/mcp` handler (out of this repo's scope).

## Ranked risks

1. **Silent trust-floor drop (FN on the gate).** `minTrust=0.9` answered under `balanced` (0.5): below-floor skills returned as if filtered. No error, no log — the caller cannot distinguish "filtered" from "ignored".
2. **Vulnerable-skill leak through appetite default.** `allowVulnerable=false` dropped ⇒ `balanced`/`adventurous` defaults allow vulnerable/contains-vulnerable rows through `buildStatusFilter`. Same silent shape, higher severity for a strict caller.
3. **MCP visibility enum hole.** Unknown band forwarded unchecked (contrast: REST 400, MCP appetite `INVALID_PARAMS` since #96). Today the failure mode is an empty/broad SQL param rather than a validation error; any future provider default for "unknown band ⇒ public" would turn it into a tenant-scope widening.
4. **Contract/consumer drift going undetected.** `SearchRequestSchema` documents the fields as the gateway contract, domain tests prove the gate honours them, gateway tests prove pass-through by reference (`search-gateway.test.ts`) — every layer except the two edges is tested, so the drop survives individually-green suites. This design's L2 cases close that seam.
5. **Snake/camel query-shape confusion (recorded, not pinned).** REST reads `runtime_env`; contract field is `runtimeEnv`. Left as a maintainer decision; pinning it here would assert a rename this run cannot verify against the hosted `POST /v1/search` body consumers.

## Test cases

| ID | Title | Risk | Level | Preconditions | Input | Expected assertion | Status |
|----|-------|------|-------|---------------|-------|-------------------|--------|
| TA-search-trust-floor-wire-1 | REST forwards `?minTrust=0.9` to SearchService | 1, 4 | L2-hermetic-e2e | Hono app with stub `SearchService` resolving a valid wire response | `GET /v1/search?q=hi&minTrust=0.9` | `200`; captured opts match `{ minTrust: 0.9 }` | implemented @`apps/local/src/search/search-trust-floor-wire.test.ts` (#293 fixed, plain `it`) |
| TA-search-trust-floor-wire-2 | REST forwards `allowVulnerable=false`; rejects out-of-range `minTrust` | 1, 2 | L2-hermetic-e2e | Same harness | `GET /v1/search?q=hi&allowVulnerable=false`, then `?minTrust=2` | First: opts `{ allowVulnerable: false }`. Second: `400` with `error.code === 'bad_request'`, search not called for the bad request | implemented @same (#293 fixed, plain `it`) |
| TA-search-trust-floor-wire-3 | SearchService forwards both fields verbatim to the gate | 1, 2, 4 | L2-hermetic-e2e | Real `SearchService` over stub `ConfidenceGate` returning an empty domain response | `search('q', { tenantId:'local', appetite:'balanced', minTrust:0.9, allowVulnerable:false })` | Gate's `FindSkillOptions` (3rd arg) matches `{ minTrust: 0.9, allowVulnerable: false }` | implemented @same (#293 fixed, plain `it`) |
| TA-search-trust-floor-wire-4 | MCP `search_skills` forwards `minTrust`/`allowVulnerable` to `findSkill` | 1, 2, 4 | L2-hermetic-e2e | Stub `SearchGatewayPort` (mirrors `search-skills.test.ts` doubles) | `{ query:'lint', appetite:'balanced', minTrust:0.9, allowVulnerable:false }` | Captured options match `{ minTrust: 0.9, allowVulnerable: false }` | implemented @`packages/mcp/src/tools/search-trust-floor-wire.test.ts` (#293 fixed, plain `it`) |
| TA-search-trust-floor-wire-5 | MCP rejects visibility outside the 4-band enum | 3 | L2-hermetic-e2e | Stub port; valid bands are `public, private, tenant_private, tenant_internal, unlisted` (REST parity, `SkillVisibilitySchema`) | `{ query:'lint', visibility:'secret' }` | Handler rejects `{ code: JSONRPC_INVALID_PARAMS }`; `findSkill` not called | implemented @same (#293 fixed, plain `it`) |
| TA-search-trust-floor-wire-6 | L3 container-Postgres E2E: below-floor + vulnerable rows excluded end to end | 1, 2 | L3-browser-or-live-e2e | Container Postgres seeded with below-floor and vulnerable-tagged rows; local node + MCP over HTTP | REST `?minTrust=0.9&allowVulnerable=false` + MCP `tools/call search_skills {minTrust:0.9, allowVulnerable:false}` | Neither seeded row in either response; control row above floor still returned | needs-runner-wiring |

Existing coverage (not duplicated): gate override semantics `packages/domain/src/intelligence/confidence-gate.test.ts`; SQL predicates `packages/domain/src/providers/pgvector-search.test.ts`; gateway pass-through `apps/local/src/mcp/search-gateway.test.ts`; REST parsing of the *other* params + appetite/visibility rejection `apps/local/src/routes/public.test.ts` (GET /v1/search suite); MCP appetite rejection #96 `packages/mcp/src/tools/search-skills.test.ts`.

## Runner/CI wiring notes

No new dependencies, configs, or workflows. Suites run under the existing Vitest projects via `pnpm exec vitest run apps/local/src/search/search-trust-floor-wire.test.ts packages/mcp/src/tools/search-trust-floor-wire.test.ts` (root `pnpm test` in CI). TA-6 needs a maintainer: a container-Postgres job (compose/airgap smoke already exists on `ubuntu-latest` per ARCHITECTURE §2) seeding below-floor/vulnerable rows — product and workflow code outside Q1, so blueprint only here. The fix for #293 flipped the five `it.fails` to plain `it`; still to do: mirror TA-4/TA-5 in `sr` (`cogniumhq/sr` `tests/mcp/search-skills.test.ts`).
