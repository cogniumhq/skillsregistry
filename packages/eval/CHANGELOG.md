# @skillsregistry/eval

## 1.0.8

### Patch Changes

- 2b98918: Dependency updates only (@types/node, @hono/node-server, astro and related minor/patch bumps). No API or behavior change.
- 9451949: Dependency updates only (hono, @hono/zod-openapi, @types/node and related minor/patch bumps). No API or behavior change.
- Updated dependencies [9ad447a]
- Updated dependencies [2b98918]
- Updated dependencies [9451949]
- Updated dependencies [ad26325]
- Updated dependencies [c6e40c4]
- Updated dependencies [5f2ca53]
- Updated dependencies [d1847ce]
  - @skillsregistry/domain@2.2.0

## 1.0.7

### Patch Changes

- 0443f1f: The eval fixtures use a neutral key for the software-composition-analysis skill, so the seeded fixture skill is now `sca-scanner` ("Sca Scanner"). Its fixture id and acceptable ids are unchanged.
- Updated dependencies [b55b68b]
- Updated dependencies [9c2e325]
- Updated dependencies [d210b4f]
- Updated dependencies [819d263]
  - @skillsregistry/domain@2.1.0

## 1.0.6

### Patch Changes

- 392ba31: Dependency bumps, no public API change. `@types/node` 22.20.3 → 22.20.5 across all six packages; `@skillsregistry/schema` also takes `drizzle-orm` 0.45.2 → 0.45.3 (patch within the 0.45 line already adopted in #151, schema definitions unchanged).

  App-level in the same change, not published so not listed above: `hono` 4.13.8 → 4.13.12, `pg` 8.23.0 → 8.23.1, `tsx` 4.23.13 → 4.23.15, `astro` 7.3.3 → 7.3.5, `jsdom` 30.1.0 → 30.1.1.

  The `astro` bump is the one that matters beyond housekeeping: it pulls `http-cache-semantics` 4.2.0 → 4.3.0, which clears **GHSA-ch52-4w7c-c8xp** (high — `max-stale` handling can disclose cross-user cached responses). That advisory is what fails `pnpm audit:prod` on `main`, and therefore on every PR that does not itself carry this lockfile.

- Updated dependencies [d63deaa]
- Updated dependencies [392ba31]
- Updated dependencies [fa39b67]
- Updated dependencies [773a0f0]
- Updated dependencies [bdb1ee2]
- Updated dependencies [174f444]
- Updated dependencies [581391c]
- Updated dependencies [bf762e1]
- Updated dependencies [2d720a1]
- Updated dependencies [ee2053f]
- Updated dependencies [c8f8336]
  - @skillsregistry/domain@2.0.1

## 1.0.5

### Patch Changes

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

- Updated dependencies [870584d]
- Updated dependencies [07be7d7]
- Updated dependencies [cb6c3f6]
  - @skillsregistry/domain@2.0.0

## 1.0.4

### Patch Changes

- Updated dependencies [ece1aa7]
  - @skillsregistry/domain@1.2.0

## 1.0.3

### Patch Changes

- Updated dependencies [0b2a971]
  - @skillsregistry/domain@1.1.1

## 1.0.2

### Patch Changes

- Updated dependencies [0fa154b]
  - @skillsregistry/domain@1.1.0

## 1.0.1

### Patch Changes

- @skillsregistry/domain@1.0.1

## 1.0.0

### Major Changes

- c554880: T-1.6: Extract `@skillsregistry/eval` from mothership.

  Search-quality eval suite for SkillsRegistry — 90+ query / expected-skill
  fixtures, Recall@1 / Recall@5 / MRR metrics, and a `skillsregistry-eval`
  CLI that measures any `/v1/search` endpoint. Ports mothership
  `src/eval/fixtures.ts`, `src/eval/metrics.ts`, `src/eval/runner.ts`, and
  `scripts/run-eval.ts` behind a stable public surface so the same suite
  runs against the Cloudflare Workers mothership and the local Node app
  from the same npm install.

  Public entry points:

  - `evalFixtures` — 90+ query / expected-skill pairs across 5 phrasing
    patterns (`direct`, `problem`, `business`, `alternate`,
    `composition`). Ships with `validateFixtures()` (pattern coverage +
    duplicate-ID + UUID-shape checks) and `getFixtureStats()`
    (per-pattern / per-skill counts).
  - `computeMetrics(results)` — Recall@1, Recall@5, MRR, average top
    score, tier distribution, per-tier accuracy, per-tier latency
    (p50/p95/p99), LLM-fallback lift, per-pattern breakdown, and
    match-source distribution.
  - `buildEvalResult(fixture, response, latencyMs)` — reduces a single
    fixture + `FindSkillResponse` into an `EvalResult` with rank and
    unknown-competitor detection.
  - `formatMetrics(metrics)` / `formatSummary(result)` /
    `formatFailedQueries(result)` — human-readable CLI output.
  - `runEvalSuite(endpoint, tenantId, options)` — programmatic entry.
    `RunEvalOptions` accepts `limit`, `verbose`, and `headers` (arbitrary
    request headers — supports `--auth`-style tokens for protected
    endpoints without leaking secrets into the URL).
  - `skillsregistry-eval` CLI binary (`bin` in `package.json`) — argument
    parser + orchestrator around `runEvalSuite`. Flags: `--endpoint`,
    `--tenant`, `--limit`, `--auth`, `--header` (repeatable),
    `--verbose`, `--show-failed`, `--help`. Exit codes: `0` for success
    rate ≥ 0.5 (with warnings for < 0.8), `1` for < 0.5 or fatal error.

  Peer stance: depends on `@skillsregistry/domain` (workspace:\*) for
  `FindSkillRequest` + `FindSkillResponse` — the only mothership types
  touched by the port. `EvalFixture` + `EvalMetrics` + `EvalResult` are
  co-located inside this package (moved out of mothership `src/types.ts`)
  so consumers only need `@skillsregistry/eval`.

  Sub-paths shipped:

  - `.` — main barrel
  - `./fixtures` — fixture data + validators
  - `./metrics` — metric compute + formatters
  - `./runner` — programmatic runner + `RunEvalOptions`
  - `./cli` — CLI entry (bin: `skillsregistry-eval`)

  Auth header support is the T-1.6 gate criterion — the mothership CLI
  never supported protected endpoints (implicit assumption that
  `api.skillsregistry.net` is anonymous read). The port adds
  `--auth "Bearer …"` and `-H "Name: Value"` (repeatable) so
  `@skillsregistry/eval` doubles as a QA gate for pre-prod tiers,
  private tenants, and the local node's tenant-locked mode without
  committing tokens to `--endpoint`.

  Verification: `pnpm --filter @skillsregistry/eval typecheck` clean,
  `pnpm --filter @skillsregistry/eval build` clean,
  `pnpm --filter @skillsregistry/eval test` 24/24 green (fixture
  validation + metric compute + formatter smoke).

  First npm publish: `1.0.0`. Fixtures dated at extraction (May 2026
  mothership fixtures.ts, unchanged).

### Patch Changes

- Updated dependencies [d6f2301]
- Updated dependencies [18bfcc5]
- Updated dependencies [2f7d6ae]
- Updated dependencies [7e688ed]
- Updated dependencies [79cf3e3]
- Updated dependencies [ec92340]
- Updated dependencies [749f168]
  - @skillsregistry/domain@1.0.0
