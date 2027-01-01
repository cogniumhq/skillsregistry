# @skillsregistry/domain

## 2.2.0

### Minor Changes

- ad26325: New policy-bucket taxonomy with a `dual-use` value for offensive-security / pentest frameworks (#105). `POLICY_BUCKETS`, `PolicyBucket` and `isPolicyBucket(value)` are exported from `@skillsregistry/domain/scoring`. Taxonomy only: no skill is assigned a bucket here (assignments belong in registry data), and trust math and status derivation are unchanged.
- 5f2ca53: Search trust floor reaches the gate (#293).

  - `search_skills` accepts `minTrust` (0..1) and `allowVulnerable`, declares both in its input schema and forwards them; they used to be dropped, so the appetite default applied. Out-of-range or wrongly typed values are rejected with JSON-RPC invalid-params (-32602).
  - `search_skills` rejects an unknown `visibility` with invalid-params instead of passing it to the provider, and advertises the allowed values as an `enum`.
  - `ConfidenceGate` includes explicit `minTrust` / `allowVulnerable` values in the `appetite` argument it gives `SearchCachePort`, so a request with its own floor is never answered from an entry cached under another one. Requests without them keep the same key. The port interface is unchanged.
  - `CompositionDetector.detect()` applies the same two overrides to its part searches when they are set.
  - New export `SKILL_VISIBILITIES`, the runtime list of `SkillVisibility`.

- d1847ce: Add `isTextNormSha256(value)`, a type guard that is true only for the 64-char lowercase hex shape `textNormSha256()` produces. Use it before comparing a stored or received fingerprint.

### Patch Changes

- 9ad447a: `normalizeRepositoryUrl` drops `?` and `#` suffixes on `github.com` and `gitlab.com` links so npm `#readme` homepages and GitHub tab URLs dedupe with the clone URL (#299). Other hosts keep query strings when they name the repository.
- 2b98918: Dependency updates only (@types/node, @hono/node-server, astro and related minor/patch bumps). No API or behavior change.
- 9451949: Dependency updates only (hono, @hono/zod-openapi, @types/node and related minor/patch bumps). No API or behavior change.
- c6e40c4: `ConfidenceGate` no longer answers from the entry of a request with another limit or other filters (#296). `limit` (when it is not the default 10), `tags`, `category`, `categories`, `domains`, `runtimeEnv`, `visibility` and `portable` now go into the `appetite` argument it gives `SearchCachePort`, next to the trust-floor overrides. Many or long options go in as a SHA-256, so the argument stays under 120 characters. A request with only defaults keeps its key, so entries an earlier version wrote for a filtered request can still answer it until they expire: change the key prefix or clear the cache on upgrade (the local node does). The port interface is unchanged.
- Updated dependencies [2b98918]
- Updated dependencies [ada61fc]
- Updated dependencies [9451949]
- Updated dependencies [c6992c7]
  - @skillsregistry/contracts@3.0.3
  - @skillsregistry/schema@1.2.4

## 2.1.0

### Minor Changes

- b55b68b: Composites are embedded, so search can find them.

  - `publishComposition(id, pool, { embedQueue })` enqueues the published composition for embedding. The queue argument is optional, so existing callers still compile, but every publishing caller should pass it: search reads `skill_embeddings` only.
  - `extendComposition` sends exactly one embed message per extend, after the new steps are in. It calls `forkSkill` with the new `{ enqueueEmbed: false }` option, so the fork is not embedded from its shorter, pre-extension step list. `forkSkill` still enqueues by default.
  - **Callers must drop their own post-call embed enqueue** after `publishComposition` (when they pass `embedQueue`) and after `extendComposition`. Each now sends the one embed message for that composite version, and an extra enqueue in the route only duplicates the work.
  - New `buildCompositeSummary` / `loadCompositionIndexText`: the one composite search-text builder. Its output matches the hosted service's deployed composite text byte for byte: the description, a workflow clause, the step names in order, the distinct step skill slugs with any `@version` stripped, and the required capabilities. `compositeIndexableText` adds the `name — slug. ` prefix. Steps come from the inline `workflow_definition` DAG, or from `composition_steps` when the DAG has none. No model call. An embed consumer should index a composite under `loadCompositionIndexText(pool, id)`.
  - Privacy: `loadCompositionIndexText` names a step's skill only when that skill is visible to the composite's audience (`isStepVisibleToComposite`). That means a public skill, or, for a tenant-private composite, a private skill of the same tenant. Any other step is listed by its own step name, or as "private step". Step skills' summaries are never included.
  - `COMPOSITION_SKILL_TYPES` and `isCompositeSkillType` are exported from one place, and every composition guard uses them.
  - New `findUnembeddedCompositions` / `enqueueCompositionEmbedBackfill`: a one-time repair job for published composites that have no embedding row. It's a dry run by default.

- 9c2e325: Add an oracle taxonomy alias layer to the scoring module (`ORACLE_TYPE_RENAMES`, `oracleTypeFor`, `oracleTypesFor`). First slice maps `undisclosed_exfiltration` to the oracle's `data_exfiltration` (#10).

### Patch Changes

- d210b4f: Test-only coverage for MCP dispatch and LLM proxy tenant resilience helpers. No runtime or public API change.
- 819d263: Remove internal references from source comments, migration comments and changelog text so the next release no longer carries them in published package contents. No runtime behavior change.
- Updated dependencies [73460d6]
- Updated dependencies [ca43618]
- Updated dependencies [819d263]
  - @skillsregistry/contracts@3.0.2
  - @skillsregistry/schema@1.2.3

## 2.0.1

### Patch Changes

- d63deaa: PgVectorProvider.index() writes workflow_definition on the skill upsert. Reindexing a composite reuses the stored definition so chk_composite_requires_workflow does not reject the proposed INSERT.
- 392ba31: Dependency bumps, no public API change. `@types/node` 22.20.3 → 22.20.5 across all six packages; `@skillsregistry/schema` also takes `drizzle-orm` 0.45.2 → 0.45.3 (patch within the 0.45 line already adopted in #151, schema definitions unchanged).

  App-level in the same change, not published so not listed above: `hono` 4.13.8 → 4.13.12, `pg` 8.23.0 → 8.23.1, `tsx` 4.23.13 → 4.23.15, `astro` 7.3.3 → 7.3.5, `jsdom` 30.1.0 → 30.1.1.

  The `astro` bump is the one that matters beyond housekeeping: it pulls `http-cache-semantics` 4.2.0 → 4.3.0, which clears **GHSA-ch52-4w7c-c8xp** (high — `max-stale` handling can disclose cross-user cached responses). That advisory is what fails `pnpm audit:prod` on `main`, and therefore on every PR that does not itself carry this lockfile.

- fa39b67: Dependency bumps, no public API change. `@skillsregistry/domain` takes nanoid 6.0.1 → 6.0.2. `@skillsregistry/schema` takes drizzle-orm 0.45.3 → 0.45.4.

  App-level in the same change, not published: hono 4.13.12 → 4.13.13, astro 7.3.5 → 7.3.8, jsdom 30.1.1 → 30.1.2. The cognium-dev action pin moves from v4.9.26 to v4.13.2.

  Root `pnpm.overrides` pins `source-map-js` to 1.2.2 so the production audit clears GHSA-68fv-2mgg-jv7q (1.2.1, pulled in by Tailwind and Vite).

- 773a0f0: Strip GitHub `/compare/` and `/security/` web UI paths when normalizing repository URLs for search dedupe.
- bdb1ee2: Strip GitHub repo tab URLs (`branches`, `graphs`, `network`, `pulse`, `watchers`, `commits`, `activity`, `archive`, `sponsors`) in repository URL dedupe identity.
- 174f444: Strip additional GitHub repo tab URLs (`forks`, `deployments`, `pages`, etc.) in repository URL dedupe identity.
- 581391c: Strip GitHub web UI paths (`/tree/`, `/blob/`, …) when normalizing repository URLs for search dedupe.
- bf762e1: Strip additional GitHub web UI paths (`pulls`, `tags`, `fork`, `stargazers`) in repository URL dedupe identity.
- 2d720a1: Strip GitLab web UI paths (`/-/tree/`, `/-/blob/`, …) when normalizing repository URLs for search dedupe.
- ee2053f: Search dedupe keys on the normalized repository URL, falling back to slug, and keeps a published row ahead of a non-published one. Distinct projects that share a display name stay in the results.
- c8f8336: `normalizeRepositoryUrl` now canonicalizes `ssh://` and `git+ssh://` clone URLs to the same `host/path` key as `https://` and `git@host:path` forms so search dedupe does not split one repository across identities.
- Updated dependencies [392ba31]
- Updated dependencies [fa39b67]
- Updated dependencies [7f5d3f5]
  - @skillsregistry/contracts@3.0.1
  - @skillsregistry/schema@1.2.2

## 2.0.0

### Major Changes

- 870584d: Move to **zod 4** (`^4.6.7`) and **`@hono/zod-openapi` 1.x** (`^1.6.3`). zod 3 has no fix for GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized constrained collections; patched in zod `>=4.6.6`), so the SDK has to cross the zod major for consumers to clear it.

  Wire shapes are unchanged: no field, enum value or OpenAPI component name changed, and ids are still checked with the zod 3 UUID shape (`z.guid()`, no RFC 9562 version/variant check), so every payload accepted by 2.x / 1.x is still accepted.

  Breaking for TypeScript / runtime consumers:

  - Exported schemas (`@skillsregistry/contracts`, `@skillsregistry/domain/composition` input schemas, `@skillsregistry/dag` `WorkflowDAG` / `WorkflowStep` / `RetryPolicy` / `InputMapping`) are zod 4 instances. Consumers must be on zod 4 themselves to compose them (`.extend`, `.merge`, `z.object({ x: ContractSchema })`), and on `@hono/zod-openapi` 1.x (peer `hono >=4.10`) to use them in `createRoute`.
  - Validation errors are zod 4 `ZodError`s: read `.issues` (`.errors` is gone), `.format()` / `.flatten()` are deprecated in favour of `z.treeifyError()` / `z.flattenError()`, and default messages changed (e.g. `Required` → `Invalid input: expected string, received undefined`). Code or tests that match on message text need updating.
  - `SkillIdParam` is now a `ZodGUID` (was `ZodString` with `.uuid()`); it still emits `format: uuid` in OpenAPI. Composition `authorId` / `skillId` likewise.
  - Single-argument `z.record(valueSchema)` was replaced by `z.record(z.string(), valueSchema)` (`MatchSourcesResponseSchema.matchSources`, `EvalCompareResponseSchema.metrics` / `summary` / `tierDistribution`, composition `inputMapping`); inferred types are unchanged.

### Patch Changes

- 07be7d7: Bump nanoid 5 → 6. Public `nanoid()` / `customAlphabet()` usage is unchanged; 6.x drops Node 18/20 which this package already does not support.
- cb6c3f6: Remove internal infrastructure hostnames and private-repo paths from published
  package contents.

  Internal hostnames appeared in the domain README and in source comments;
  `.specifica/...` paths appeared in several comments and in the
  `0025_mcp_invocations.sql` migration header. All are replaced with
  neutral wording.

  No API, type, runtime default or behaviour changes — every occurrence was a
  comment, a README line, or a test URL, never a functional default. This is a
  patch only because these packages publish `README.md` (and, for schema, the
  `.sql` file) inside the tarball, so the artifact contents genuinely differ.

- Updated dependencies [407f3af]
- Updated dependencies [870584d]
- Updated dependencies [07be7d7]
- Updated dependencies [cb6c3f6]
  - @skillsregistry/contracts@3.0.0
  - @skillsregistry/schema@1.2.1

## 1.2.0

### Minor Changes

- ece1aa7: Search filters: `PgVectorProvider` now owns the `unlisted` rule — search never returns `unlisted` rows (direct-lookup-only per migration 0035), so consumers no longer post-filter; the default visibility clause is the full 4-band owner set (`private`, `tenant_private`, `tenant_internal`) and an explicit non-public band is scoped to the caller's tenant. New additive facet filters `categories?: string[]` (matches `category` or any `categories[]`) and `domains?: string[]` (matches `domain`, schema 0037) on `SearchFilters` / `FindSkillOptions` — OR within a dimension, AND across (sr#30). New `APPETITES` runtime list beside the `Appetite` type for edge validation.

### Patch Changes

- Updated dependencies [ece1aa7]
- Updated dependencies [2310e0d]
  - @skillsregistry/schema@1.2.0

## 1.1.1

### Patch Changes

- 0b2a971: `PgVectorProvider.vectorSearch` restructured to KNN-first (the X8 fix).

  The previous shape (`SELECT DISTINCT ON (s.slug) ... ORDER BY s.slug, version_rank DESC, dist ASC`) forced Postgres to compute the halfvec `<=>` distance for every row in `skill_embeddings` on every uncached query — a parallel seq scan + sort — because HNSW returns rows in _distance_ order but `DISTINCT ON (s.slug)` needed _slug_ order first. Measured against a ~102K-row prod corpus: **6432ms vs 143ms** for the same top-K done index-first (~45× penalty on the dominant cost of every cold search).

  Fix: the query now pulls the top-K nearest candidates in a CTE (HNSW-served), then dedups by slug + applies the `s.*` filters on the small candidate set. `s.tenant_id IN ($1, 'default')` and the embedding NOT-NULL guard are inlined in the CTE where they're cheap. `s.*` filters (status / minTrust / contentSafety / executionLayer / category / tags / visibility / runtimeEnv / portable) remain post-join. Result shape, filter semantics, and best-version-per-slug ordering are byte-identical.

  Candidate budget defaults to 200 (LIMIT on the CTE) — pgvector's `hnsw.ef_search` (default 40) is the real bound on how many rows the index returns; the LIMIT is a generous ceiling so that raising `ef_search` globally lets the extra candidates flow through automatically. A per-query `SET LOCAL hnsw.ef_search` was tried and dropped — the ~130ms of extra round-trips over Hyperdrive outweighed the recall gain.

  Retires the equivalent runtime instance-override the mothership had carried since 2026-07-16. The mothership bumps this pin and drops its override in the same close-out.

## 1.1.0

### Minor Changes

- 0fa154b: `FindSkillRequest` + `FindSkillOptions` gain optional `minTrust` (0..1) and `allowVulnerable` (boolean) fields. When set they override the appetite-derived defaults inside `ConfidenceGate.findSkill()`; when absent, `appetiteToTrustThreshold` / `appetiteToAllowVulnerable` continue to drive.

  Also introduces the shared `SkillVisibility` union (`public | private | tenant_private | tenant_internal | unlisted`), replacing the previous 3-value inline union on `FindSkillRequest.visibility`, `FindSkillOptions.visibility`, and `SearchFilters.visibility`. Matches the migrated CHECK constraint in `@skillsregistry/schema@1.1.0` and the enum in `@skillsregistry/contracts@1.2.0`.

### Patch Changes

- Updated dependencies [5e6018b]
- Updated dependencies [031265b]
- Updated dependencies [0fa154b]
- Updated dependencies [031265b]
- Updated dependencies [0fa154b]
  - @skillsregistry/contracts@1.1.0
  - @skillsregistry/schema@1.1.0

## 1.0.1

### Patch Changes

- Updated dependencies [020250d]
  - @skillsregistry/contracts@1.0.1

## 1.0.0

### Major Changes

- d6f2301: Scaffold `@skillsregistry/domain` at `0.1.0` with the five adapter
  interfaces that define the ports side of the hexagonal boundary:

  - `KvAdapter` — key-value cache (CF KV / Postgres `kv_store`)
  - `QueueAdapter<T>` — background dispatch (CF Queues / in-memory)
  - `ArtifactAdapter` — blob storage (R2 / filesystem)
  - `EmbedderAdapter` — text embeddings with `EmbedderIdentity` for
    cross-model write safety
  - `AfterResponse` — deferred work (`waitUntil` / `setImmediate`)

  No domain logic yet. Sub-modules land per subtasks T-1.4b → T-1.4f
  on the internal roadmap; `1.0.0` publishes
  after all are complete so consumers see one stable surface.

### Minor Changes

- 18bfcc5: T-1.4e: Port `src/composition/*` from mothership behind the composition
  adapter bundle.

  New module at `packages/domain/src/composition/`:

  - `forkSkill(sourceId, authorId, authorType, adapters)` — clone a
    published skill as a `forked` draft with lineage. Trust reset via
    `BASE_TRUST[root_source]`; composition sources copy their step list.
  - `copySkill(sourceId, authorId, authorType, adapters)` — clone with a
    hard trust reset (0.5) and no lineage.
  - `createComposition(input, adapters)` — build an `auto-composite` from
    an ordered step list. v5.0 trust rule preserved: `min(step trusts) ×
0.90`.
  - `extendComposition(compositionId, newSteps, authorId, authorType,
adapters)` — fork a composition and append steps, recomputing trust +
    capabilities.
  - `publishComposition(compositionId, pool)` — draft → published, gated
    on every step still being published.
  - `getAncestry(id, pool)`, `getForks(id, pool)`, `getDependents(id, pool)`
    — lineage projections.
  - `getCompositionBySlug(pool, slug, tenantId, options)` — allowlisted
    composition-detail loader with tenant visibility filter and
    configurable `shareUrlHost`.

  New adapter bundle at `composition/adapters.ts`:

  - `CompositionAdapters { pool, embedQueue, scanQueue }` — every
    write-side function takes this instead of ad-hoc `Env` bindings.
  - `EmbedQueueMessage { skillId, action: 'embed' }` and
    `CogniumScanQueueMessage { skillId, priority, timestamp }` — typed
    queue payloads matching mothership's on-wire shape.
  - Both queues are consumed via the existing `QueueAdapter<T>` port —
    no new adapter interface, just typed instantiations.

  Typed error classes at `composition/errors.ts`:

  - `NotFoundError` (source skill missing / not published).
  - `ValidationError` (bad input, wrong state, unpublished step, etc.).

  Zod input validators at `composition/schema.ts` — verbatim port of
  `forkInputSchema`, `copyInputSchema`, `compositionInputSchema`,
  `extendInputSchema` for consumers to run at the transport boundary.

  New dependencies (both peer-safe, small, no native bindings):

  - `nanoid ^5.1.6` — used for slug suffixes on fork/copy/compose.
  - `zod ^3.23.0` — direct dep for `composition/schema.ts` (was already
    transitive via `@skillsregistry/contracts`).

  Ships new subpath: `@skillsregistry/domain/composition`.

  Env-binding refactor: mothership's `env.EMBED_QUEUE.send(...)` and
  `env.COGNIUM_QUEUE.send(...)` calls are now routed through the two
  `QueueAdapter<T>` slots in `CompositionAdapters`. Mothership binds them
  to CF Queues; the local node binds them to Postgres LISTEN/NOTIFY or
  in-memory. Best-effort semantics preserved (queue failures logged +
  swallowed so the write itself always succeeds).

  No behavioral change to the trust math, lineage traversal, or tenant
  visibility filter versus mothership.

- 2f7d6ae: T-1.4d: Port `src/intelligence/*` from mothership behind runtime-agnostic adapters.

  - `ConfidenceGate` — three-tier orchestrator (T1 immediate, T2 optional LLM expansion, T3 full deep search). Takes an options struct pinning every tunable knob (mode-aware t1/t2 thresholds, gap + cluster density, deep-search on/off, reranker on/off, skip-reranker gap, circuit-breaker knobs, name-boost weight). Runs `log()` + `cache.set()` through `AfterResponse.run(...)` instead of raw `ctx.waitUntil(...)`.
  - `DeepSearch` — talks to the LLM strictly through `LlmAdapter.complete`; mode-aware `tier2Threshold` default mirrors `PgVectorProvider` / `ConfidenceGate` (linear 0.42, RRF 0.018).
  - `CompositionDetector` — same shape; options-only constructor.
  - `Reranker` — takes `SqlPool` + `CircuitBreaker` + `RerankerBackend` + `topN` option.
  - `RerankerBackend` port + `LiteLLMRerankBackend` (Cohere-shape HTTP; runs anywhere `fetch` exists). The `WorkersAIRerankBackend` and `createRerankerBackend(env)` factory stay in mothership — they need a CF-specific runtime binding.

  New adapter ports at `packages/domain/src/adapters/`:

  - `LlmAdapter` (`complete({ system, user, maxTokens })`) — replaces every `env.AI.run(env.LLM_MODEL, {messages, max_tokens})` call.
  - `SearchCachePort` (`get`/`set` keyed by `query + tenantId + appetite`) — replaces the KV-backed `SearchCache`.
  - `SearchLoggerPort` (`buildLogEntry`, `log`, `estimateEmbeddingCost`) — replaces the `SearchLogger` service.

  New domain types at `packages/domain/src/types.ts`:

  - `Appetite`, `appetiteToTrustThreshold`, `appetiteToAllowVulnerable`.
  - `FindSkillRequest`, `FindSkillResponse`, `SkillResult`.
  - `CompositionResult`.
  - `SearchLogEntry`.

  `exactOptionalPropertyTypes` relaxed in `packages/domain/tsconfig.json` to match the mothership's `strict: true` ergonomics — the option-heavy port shape (`foo?: string` populated from optional inputs) breaks under the stricter flag. Rationale documented inline.

  Ships new subpath exports: `@skillsregistry/domain/intelligence`.

  No behavioral change to tier classification, reranker skip logic, deep-search merge, or the name-boost + dedup pipeline versus mothership.

- 7e688ed: T-1.4c: Port `src/providers/*` from mothership behind the domain's runtime-agnostic ports.

  - Adds `SearchProvider` interface (verbatim port) and `PgVectorProvider` concrete implementation.
  - Constructor drops CF `Env` dependency in favor of `PgVectorProviderOptions { pool: SqlPool, ...tuningKnobs }`. All ten tuning knobs (fusion mode, RRF k, tier thresholds, blend weights, trust-boost weights, candidate pool multiplier) exposed as typed optional fields with the mothership's defaults preserved.
  - Introduces `SqlPool` / `SqlConnection` / `SqlClient` / `SqlQueryResult` ports in `packages/domain/src/adapters/sql.ts`. Structurally compatible with `pg.Pool` and `@neondatabase/serverless`, so consumers pass their driver's pool through unchanged.
  - Adds search-facing domain types (`SkillInput`, `EmbeddingSet`, `SearchFilters`, `SearchOptions`, `SearchResult`, `ScoredSkill`, `ConfidenceSignal`, `SearchMeta`, plus the skill status / type / tier / badge unions) at `src/types.ts`.
  - Adds `textNormSha256` + `normalizeText` at `src/ingestion/text-fingerprint.ts` (verbatim port) — used by the embed-cache gate to keep `skill_embeddings.text_norm_sha256` in lockstep with migration 0024.
  - Ships new subpath exports: `@skillsregistry/domain/providers` and `@skillsregistry/domain/types`.

  No behavioral changes to fusion, scoring, indexing, or transaction shape versus mothership. Consumers inject a `SqlPool` at boot; the domain code owns retrieval strategy end-to-end.

- 79cf3e3: Port `src/resilience/*` from the mothership under the new adapter ports:

  - `CircuitBreaker` — unchanged, closed / open / half-open state machine
  - `TenantCircuitRegistry` — per-tenant breaker factory. Constructor now
    takes `{ threshold, cooldownMs }` options only; the mothership's `Env`
    dependency is gone (callers pull env vars themselves)
  - `LLMProxyRateLimiter` — sliding-window per-tenant per-stage counter.
    Rewritten against `KvAdapter` + `AfterResponse`; no more
    `env.SEARCH_CACHE` / `waitUntil` couplings. Degrades open (no-op) when
    no `KvAdapter` is provided, matching the mothership's KV-missing
    behavior. Key namespace `llmproxy-rl:{stage}:{tenantId}:{minute}`
    preserved so counters remain wire-compatible if the mothership adopts
    this port later.

  Exposed via the new `@skillsregistry/domain/resilience` subpath and the
  package root barrel. No breaking changes to consumers — this package is
  pre-1.0 and gains capabilities on each T-1.4x subtask; 1.0 lands with
  T-1.4f.

- ec92340: T-1.4f: Port `src/cognium/scoring-policy.ts` from mothership as
  `@skillsregistry/domain/scoring`.

  - `BASE_TRUST` + `MAX_TRUST` constants (source provenance floor + ceiling)
  - `computeTrustScore(skill, findings)` — Circle-IR-derived trust math with
    phase-specific (`sast` / `instruction_safety` / `capability_mismatch`)
    classification.
  - `capTrustBySource`, `deriveStatus`, `deriveTier`, `clampTrust`.
  - D2 publisher-signature adjustments: `effectiveTrustBadge` (badge gate),
    `applyRevocationScoring(pool, keyId, penalty)` — SQL-side revocation
    cascade takes a plain numeric `penalty` instead of an `Env`.
  - `parsePositiveFloat` exported so consumers can mirror the mothership's
    env-var → number parsing behavior exactly.
  - `DEFAULT_SIGNATURE_BONUS` (0.05) + `DEFAULT_SIGNATURE_REVOKED_PENALTY`
    (0.20) — kept as named constants so consumers can wire env fallbacks
    without hardcoding.
  - `buildRemediationMessage(finding, skill)` remediation-string builder.

  New domain types at `packages/domain/src/types.ts`:

  - `CircleIRAnalysisPhase` — `'sast' | 'instruction_safety' | 'capability_mismatch'`.
  - `ScanFinding` — normalized finding shape consumed by scoring.
  - `SkillRow` — minimal skill projection the scoring policy reads.

  Ships new subpath: `@skillsregistry/domain/scoring`.

  Env-binding refactor: mothership's `trustSignatureBonus(env)` and
  `trustSignatureRevokedPenalty(env)` helpers stay in the mothership (they
  read `env.TRUST_SIGNATURE_*` — CF-runtime-specific). The domain exports
  the raw parser + defaults so the consumer computes the number once at
  boot and passes it in.

  No behavioral change to trust math, tier derivation, or badge-gate logic
  versus mothership.

### Patch Changes

- 749f168: Unit test coverage across all six domain sub-modules. 341 new tests:

  - **scoring/policy** — 98 tests, 100% coverage. All finding types,
    D2 signature bonus/revocation, tier boundaries, cascade impact.
  - **ingestion/text-fingerprint** — 19 tests, 100% coverage. Web
    Crypto SHA-256 across empty/short/long/binary inputs.
  - **providers/pgvector-{fusion,search,index}** — 82 tests, 95.67%
    coverage. Fusion weights, SqlPool query-shape assertions,
    distance-metric round-trips.
  - **intelligence** — 65 tests, 95.72% coverage. Confidence-gate
    tier classification with `SKIP_RERANKER_GAP`, deep-search T3 rescue,
    reranker fan-in, backend fetch with undici MockAgent.
  - **composition** — 77 tests, 91.6% coverage. Fork / copy / compose /
    extend / publish / lineage / get-composition all through the SqlPool
    - QueueAdapter port.

  Package now above the 90% publish gate.

- Updated dependencies [11f1b3c]
- Updated dependencies [6f1f241]
- Updated dependencies [749f168]
- Updated dependencies [749f168]
  - @skillsregistry/contracts@2.0.0
  - @skillsregistry/schema@2.0.0
