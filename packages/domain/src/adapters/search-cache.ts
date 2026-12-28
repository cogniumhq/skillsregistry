// ══════════════════════════════════════════════════════════════════════════════
// SearchCachePort — response cache used by the confidence gate
// ══════════════════════════════════════════════════════════════════════════════
//
// The confidence gate short-circuits repeated queries with a cache lookup at
// the top of `findSkill`. Concrete implementations are runtime-specific:
//   - Cloudflare KV (mothership)
//   - Node LRU (local dev)
//   - Postgres materialized view (self-hosted at scale)
//
// The port stays intentionally coarse — three fields (query, tenantId,
// appetite) key the entry; the value is the full `FindSkillResponse` blob
// exactly as returned to the caller. Providers own TTL, eviction, and
// serialization.
//
// `appetite` is an opaque key part, not always a bare `Appetite`: the gate
// appends every other option that can change the result (a trust floor, a
// limit other than the default, filters), e.g. `balanced+minTrust=0.9+limit=50`.
// Use it verbatim; do not parse or validate. Many or long options are appended
// as a SHA-256 instead, so the part stays under 120 characters.
//
// `tier` on `set()` gives providers a lever if they want cheaper hot paths
// to live longer (T1 hits are fast + cheap; T3 hits are expensive to
// recompute). It's advisory; not part of the cache key.
//
// ══════════════════════════════════════════════════════════════════════════════

import type { FindSkillResponse } from '../types.js';

export interface SearchCachePort {
  /**
   * Return a previously-cached response for this (query, tenantId,
   * appetite) triple, or `null` if there's no hit. Callers treat any
   * error / timeout as a miss — implementations should catch and swallow
   * their own transport failures.
   */
  get(
    query: string,
    tenantId: string,
    appetite: string
  ): Promise<FindSkillResponse | null>;

  /**
   * Persist a fresh response. `tier` is the confidence tier that produced
   * the response — providers may use it to bias TTL or eviction. Callers
   * fire `set()` via `AfterResponse` so slow persistence never blocks the
   * response.
   */
  set(
    query: string,
    tenantId: string,
    appetite: string,
    response: FindSkillResponse,
    tier: number
  ): Promise<void>;
}
