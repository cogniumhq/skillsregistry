# Flow: revocation delta apply (mothership → local mirror)

## Flow diagram

```mermaid
sequenceDiagram
  participant Poll as Poll scaffold (missing)
  participant UC as UpstreamClient.syncRevocations
  participant MS as mothership GET /v1/sync/revocations
  participant Apply as Apply step (missing)
  participant DB as Local skills table
  participant Search as pgvector search
  participant Get as SkillsClient.getSkill

  Poll->>UC: syncRevocations(since|cursor)
  UC->>MS: GET /v1/sync/revocations?since=<cursor>
  MS-->>UC: SkillRevocationSyncResponse (events + next_cursor)
  UC-->>Poll: parsed page (cursor pass-through)
  Poll->>Apply: persist (source=mothership, event_id) + mark revoked
  Apply->>DB: UPDATE skills SET status='revoked' ...
  Search->>DB: excludes status IN ('revoked','draft','degraded')
  Get->>DB: loadLocal(id|slug|mothership_skill_id)
```

Today only the middle hop exists: `UpstreamClient.syncRevocations()` parses
and paginates (two-page hermetic test, opaque `next_cursor` pass-through).
No poll scaffold calls it on a timer, and no apply step writes the events
into the local `skills` table — so a skill revoked on the mothership stays
servable from the local mirror (search already excludes `status='revoked'`
rows via `BLOCKED_STATUSES`, and `getSkill` serves any local row with no
revoked check; the `writeThrough` cache path `ON CONFLICT (slug, version)`
refreshes trust columns but never `status`).

## Cross-repo & trust boundaries

| Piece | Producer / owner | File |
|-------|-----------------|------|
| Event envelope + `event_id` idempotency key | the hosted registry | `src/routes/sync.ts` (`makeEventId` = `skill_id@revoked_at_iso`) |
| Contract (`SkillRevocationEventSchema` / `SkillRevocationSyncResponseSchema`) | this repo | `packages/contracts/src/upstream.ts` |
| Producer pagination (composite `(revoked_at, id)`, scope-filtered internet ingress) | the hosted registry | `src/routes/sync.ts`, `tests/routes/sync.test.ts` |
| Consumer pull (`syncRevocations` through air-gap gate → bucket → breaker → `UpstreamError` decode) | this repo | `apps/local/src/upstream-client/client.ts`, `client.test.ts` |
| Search exclusion of revoked rows | this repo | `packages/domain/src/providers/pgvector-provider.ts` (`BLOCKED_STATUSES`) |
| Local read serving any row incl. revoked | this repo | `apps/local/src/skills/skills-client.ts` (`getSkill`/`loadLocal`/`writeThrough`) |

Trust boundary: the mothership feed is authoritative for remote revocation
state; the local table is authoritative for locally-published rows. Internet
ingress to the producer is scope-filtered (public rows + caller's own
tenant); internal ingress keeps the full feed. The open issue
`cogniumhq/skillsregistry#257` tracks the `next_cursor` typing note
(opaque on the wire, `z.string().optional()` in the contract since the fix).

## E2E harness design

| Level | Execution | Fixtures |
|-------|-----------|----------|
| L1 | Zod parse of producer-shaped pages | `packages/contracts` suite — `SkillRevocationSyncResponseSchema` accepts opaque `next_cursor`, rejects malformed cursors only at decode in the hosted registry |
| L2 | In-process `UpstreamClient` with `fakeFetch` queue + fake `Pool` for the apply guard assertions | `apps/local/src/upstream-client/revocation-delta-hermetic.test.ts` (this run): pull-ordering + staleness guards — the executable half of the missing scaffold |
| L3 | Full Hono route + timer-driven poller applying pages to a real Postgres, asserting search exclusion + `getSkill` surfacing | `needs-runner-wiring`: no poll scaffold, no apply SQL, and no `GET /v1/sync` local route exist yet; needs product code (out of QE scope) + container Postgres |

Mocks: `fakeFetch` queues producer pages (no network). No live Postgres —
the L2 suite pins the ordering/staleness invariants the future apply step
must obey, using only parsed envelopes.

Exit codes: none added (library assertions under the existing Vitest
projects; no new scripts).

## Ranked risks

1. **Stale trust (serves revoked skills)** — nothing applies pulled events,
   so a mothership-revoked skill stays searchable/servable locally until an
   operator intervenes. Highest severity: security revocations (`CWE-*`,
   `key_revoked`) keep resolving.
2. **Cursor regression re-stalls the poll** — passing anything but the opaque
   `next_cursor` through verbatim as the next `since=` re-fetches page 1 or
   skips rows; composite `(revoked_at, id)` ties make ISO-truncation lossy.
3. **Replay / reorder double-applies** — without `(source, event_id)`
   idempotency the same revocation applied twice (or pages arriving out of
   order) must still converge to one `status='revoked'` row.
4. **`skill.deprecated` (soft) must not hard-block** — the contract carries
   both `skill.revoked` and `skill.deprecated`; search `BLOCKED_STATUSES`
   only lists `revoked`, so a soft event must never flip a row to `revoked`.
5. **Cross-tenant apply leak** — the producer scope-filters internet callers;
   the local apply must only mark rows the node is entitled to mirror
   (mothership-linked rows), never a local-only row with a colliding slug.

## Test Case table

| ID | Title | Risk | Level | Preconditions | Input | Expected assertion | Status |
|----|-------|------|-------|---------------|-------|-------------------|--------|
| TA-revocation-delta-apply-1 | Poll follows opaque cursor verbatim until pages exhaust | 2 | L2-hermetic-e2e | Two queued producer pages; page 1 carries opaque `next_cursor` | `syncRevocations(since)` → `syncRevocations(page1.next_cursor)` | Second request URL is `?since=<url-encoded opaque cursor>`; `page2.next_cursor` is `undefined`; merged `event_id`s are `[evt_a, evt_b]` | implemented @`apps/local/src/upstream-client/revocation-delta-hermetic.test.ts` |
| TA-revocation-delta-apply-2 | Poll stops cleanly on an empty page with no cursor | 2 | L2-hermetic-e2e | Queued page with `events: []` and no `next_cursor` | Single `syncRevocations(since)` | `events` is `[]`, `next_cursor` is `undefined`, exactly one fetch call | implemented @same |
| TA-revocation-delta-apply-3 | Apply is idempotent on replayed events | 3 | L2-hermetic-e2e | Same event delivered twice (replay) | `dedupeRevocationEvents([a, a2-same-event_id])` | One entry; survivor keeps first-seen order | implemented @same |
| TA-revocation-delta-apply-4 | `skill.deprecated` never flips a row to revoked | 4 | L2-hermetic-e2e | Mixed `skill.revoked` + `skill.deprecated` events | `selectRevocationsToApply(events)` | Only `skill.revoked` events selected; deprecated slugs excluded | implemented @same |
| TA-revocation-delta-apply-5 | Stale re-poll never un-revokes (monotonic apply) | 1 | L2-hermetic-e2e | Prior applied `event_id`s persisted | `filterUnappliedEvents(seen, events)` with overlap | Already-seen `event_id`s filtered; only new events returned | implemented @same |
| TA-revocation-delta-apply-6 | L3 poll→apply→search-exclusion→getSkill E2E | 1, 5 | L3-browser-or-live-e2e | Poll scaffold + apply SQL + container Postgres | Poll two pages, apply, query search + `getSkill` | Revoked rows excluded from search, surfaced as revoked on read | needs-runner-wiring (no scaffold/apply SQL/local route yet; product code out of QE scope) |

## Runner/CI wiring notes

No new dependencies, configs, or workflows. The L2 suite runs under the
existing `apps/local` Vitest project (`pnpm test`). The L3 case (TA-6)
needs a maintainer: a poll scaffold (timer + KV-persisted cursor), an apply
step (`UPDATE skills SET status='revoked' ... WHERE mothership_skill_id =`
+ `(source, event_id)` dedupe table), and a container-Postgres job — all
product code outside Q1, so no PR from this run may include them.
