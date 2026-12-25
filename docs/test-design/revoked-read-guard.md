# Flow: revoked read guard (local search/read/MCP stay consistent)

## Flow diagram

```mermaid
sequenceDiagram
  participant MS as Mothership revocation feed
  participant DB as Local skills table
  participant Get as SkillsClient.getSkill
  participant Route as GET /v1/skills/:id
  participant Lookup as McpSkillLookup
  participant Tool as get_skill MCP tool
  participant Search as pgvector search (BLOCKED_STATUSES)

  MS-->>DB: revocation applied (status='revoked', future apply step)
  Get->>DB: loadLocal (id | slug | mothership_skill_id)
  DB-->>Get: row incl. revoked status + reason columns
  Get-->>Route: throws UpstreamError('not_found') on revoked row
  Route-->>Route: upstreamErrorToResponse → 404 not_found
  Lookup->>Get: getSkillBySlug(slug, tenantId)
  Get-->>Lookup: throws UpstreamError('not_found')
  Lookup-->>Tool: { found: false }
  Tool-->>Tool: { value: { error: 'Skill not found' }, isError: true }
  Search->>DB: status NOT IN ('revoked','draft','degraded')
```

## Cross-repo & trust boundaries

| Piece | Producer / owner | File |
|-------|-----------------|------|
| Revocation event envelope + `event_id` idempotency key | hosted registry (mothership) | sibling feed `GET /v1/sync/revocations` |
| Local apply target columns (`status='revoked'`, `revoked_reason`, remediation) | this repo | `apps/local/src/skills/skills-client.ts` (`SKILL_ROW_COLUMNS`) |
| Search exclusion of revoked rows | this repo | `packages/domain/src/providers/pgvector-provider.ts` (`BLOCKED_STATUSES`) |
| Read-path consistency guard (landed in #284) | this repo | `apps/local/src/skills/skills-client.ts` (`getSkill` rejects revoked rows) |
| MCP not-found envelope | this repo | `packages/mcp/src/tools/get-skill.ts` |

Trust boundary: the mothership feed is authoritative for remote revocation
state; the local table is authoritative for locally-published rows. A revoked
row must read as absent on every local surface even though its columns stay
queryable for operator forensics (reason, remediation, replacement). The
`skill.deprecated` soft state stays servable — only hard `revoked` is guarded.

## E2E harness design

| Level | Execution | Fixtures |
|-------|-----------|----------|
| L1 | Pure `formatSkillDetail(row)` contract shape | `skills-client` row factory in new suite — revoked rows keep `status: 'revoked'` plus reason/remediation columns |
| L2 | `SkillsClient.getSkill` with programmable fake `Pool` + `McpSkillLookup` over a stubbed client + `get_skill` tool handler over a stubbed port | Hermetic: no Postgres, no network; pool answers `loadLocal` with one row |
| L3 | Full Hono `GET /v1/skills/:id` + live `POST /mcp get_skill` against container Postgres holding a revoked row | `needs-runner-wiring`: no seeded revoked row and no container DB in CI unit jobs |

Mocks: hand-rolled `pool.query` queues (one `loadLocal` SELECT), stubbed
`SkillsClient`/`SkillLookupPort` fakes. Assert thrown `UpstreamError.code`,
`{ found: false }`, and the MCP `isError` envelope — never only "does not
throw". Every assertion names the exact wire shape so a guard that stops
firing turns the suite red.

Exit codes: none added (library assertions under the existing Vitest
projects; no new scripts).

## Ranked risks

1. **Stale trust (serves revoked skills)** — before #284, `loadLocal` returned
   any row and `formatSkillDetail` passed `status` through, so a revoked row
   was served `200` on `GET /v1/skills/:id` while search already excluded it.
   #284 added the guard; TA-1 now pins it.
2. **Read/write-through resurrection** — a revoked local row refreshed by
   `ON CONFLICT (slug, version)` trust-column update, or an upstream body
   served verbatim on local miss, can re-expose revoked content.
3. **MCP bypass** — `McpSkillLookup` delegates to `getSkill`, so any guard
   gap in `getSkill` propagates to `get_skill` tool consumers.
4. **Soft-state over-block** — guarding on `deprecated`/`archived` as well as
   `revoked` would hide still-servable skills (search `BLOCKED_STATUSES`
   only lists `revoked`, `draft`, `degraded`).
5. **Cross-tenant apply leak (future apply step)** — the apply must only mark
   mothership-linked rows, never a local-only row with a colliding slug.

## Test Case table

| ID | Title | Risk | Level | Preconditions | Input | Expected assertion | Status |
|----|-------|------|-------|---------------|-------|-------------------|--------|
| TA-revoked-read-guard-1 | Revoked local row reads as `not_found` (never served 200) | 1 | L2-hermetic-e2e | Fake pool returns a `status='revoked'` row for `loadLocal` | `getSkill('evil-tool')` | Rejects with `UpstreamError` `code === 'not_found'`; message names the id; upstream `getSkill` never called | implemented @same; the guard landed in #284 (fixes #276/#279), so this is a plain passing test |
| TA-revoked-read-guard-2 | Revoked envelope keeps forensics (reason + remediation + replacement) | 1 | L2-hermetic-e2e | Same revoked row factory | `formatSkillDetail(revokedRow)` | `status === 'revoked'`, `revokedReason`/`remediationMessage`/`remediationUrl`/`replacementSkillId` pass through verbatim | implemented @same |
| TA-revoked-read-guard-3 | `skill.deprecated` soft state stays servable | 4 | L2-hermetic-e2e | Fake pool returns a `status='deprecated'` row | `getSkill('soft-tool')` | Resolves `{ source: 'local' }`; `skill.status === 'deprecated'` | implemented @same |
| TA-revoked-read-guard-4 | MCP `get_skill` maps revoked to tool-level not-found (no JSON-RPC error) | 3 | L2-hermetic-e2e | `McpSkillLookup` over a stubbed `SkillsClient` whose `getSkill` throws `not_found` | `lookup.getSkillBySlug('evil-tool', 't1')` then `getSkillTool.handler({ slug }, ctx)` | Lookup resolves `{ found: false }`; tool returns `{ value: { error: 'Skill not found', slug }, isError: true }` with no `resolvedSkillId` | implemented @`apps/local/src/mcp/revoked-read-guard.test.ts` + `packages/mcp/src/tools/get-skill-revoked.test.ts` |
| TA-revoked-read-guard-5 | L3 route + MCP E2E against container Postgres with a seeded revoked row | 1, 3, 5 | L3-browser-or-live-e2e | Poll/apply scaffold + container Postgres + seeded `status='revoked'` row | `GET /v1/skills/:id` + `POST /mcp tools/call get_skill` + search query | Route is `404 not_found`; MCP tool is `isError` not-found; search excludes the slug; no JSON-RPC-level error | needs-runner-wiring (no apply scaffold, no seeded revoked row, no container DB in unit CI) |

## Runner/CI wiring notes

No new dependencies, configs, or workflows. The L2 suites run under the
existing Vitest projects (`apps/local`, `@skillsregistry/mcp`) via root
`pnpm test` / `pnpm --filter ... exec vitest run <file>`. The L3 case (TA-5)
needs a maintainer: a poll/apply scaffold plus a container-Postgres job that
seeds one `status='revoked'` row and asserts the three surfaces above — all
product code and workflow config outside Q1, so no PR from this run includes
them.
