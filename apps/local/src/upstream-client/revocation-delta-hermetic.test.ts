// ══════════════════════════════════════════════════════════════════════════════
// revocation-delta-hermetic — L2 hermetic E2E for the revocation delta flow.
//
// `UpstreamClient.syncRevocations()` (the pull hop) exists, but no poll
// scaffold calls it and no apply step persists its events — a mothership
// revocation never reaches the local `skills` table (see
// `docs/test-design/revocation-delta-apply.md`). Product code that adds the
// scaffold/apply SQL is out of QE scope (Q1), so this suite pins the
// ordering/staleness invariants the future apply step must obey, using only
// parsed envelopes plus two pure guard helpers that the scaffold can import
// verbatim:
//
//   - `selectRevocationsToApply` — hard `skill.revoked` events only; soft
//     `skill.deprecated` events must never flip a row to `revoked`.
//   - `filterUnappliedEvents` / `dedupeRevocationEvents` — `(event_id)`
//     idempotency: replays and out-of-order pages converge to one apply.
//
// TA-revocation-delta-apply-{1..5}. TA-6 (full poll→apply→search E2E) stays
// `needs-runner-wiring` until the scaffold exists.

import { describe, expect, it } from 'vitest';
import type { UpstreamConfig } from '../config.js';
import type { SkillRevocationEvent } from '@skillsregistry/contracts';
import { UpstreamClient } from './client.js';

/**
 * Keep only hard revocations. Soft `skill.deprecated` events stay callable
 * on the mothership and must never flip a local row to `revoked` (search
 * `BLOCKED_STATUSES` only lists `revoked` — a soft event applied as a hard
 * one would silently hide a still-servable skill).
 */
export function selectRevocationsToApply(
  events: SkillRevocationEvent[],
): SkillRevocationEvent[] {
  return events.filter((e) => e.event_type === 'skill.revoked');
}

/**
 * Drop events whose idempotency key was already applied. Re-polls,
 * replays and out-of-order pages must converge: applying the same
 * `event_id` twice flips the row once, and a stale re-poll never
 * un-revokes (monotonic apply — revocation has no inverse on this feed).
 */
export function filterUnappliedEvents(
  appliedEventIds: ReadonlySet<string>,
  events: SkillRevocationEvent[],
): SkillRevocationEvent[] {
  return events.filter((e) => !appliedEventIds.has(e.event_id));
}

/**
 * Dedupe a single batch on `event_id`, keeping first-seen order. The
 * producer emits deterministic `event_id = skill_id@revoked_at_iso`, so a
 * replayed page carries byte-identical keys.
 */
export function dedupeRevocationEvents(
  events: SkillRevocationEvent[],
): SkillRevocationEvent[] {
  const seen = new Set<string>();
  const out: SkillRevocationEvent[] = [];
  for (const e of events) {
    if (seen.has(e.event_id)) continue;
    seen.add(e.event_id);
    out.push(e);
  }
  return out;
}

type FetchImpl = typeof fetch;

function fakeFetch(
  queue: Array<{ status: number; body?: unknown }>,
): { impl: FetchImpl; calls: Array<{ url: string }> } {
  const calls: Array<{ url: string }> = [];
  const impl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url });
    const next = queue.shift();
    if (next === undefined) throw new Error(`fakeFetch: no page queued for ${url}`);
    return new Response(JSON.stringify(next.body ?? {}), {
      status: next.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as FetchImpl;
  return { impl, calls };
}

const CONFIG: UpstreamConfig = {
  baseUrl: 'https://api.skillsregistry.net',
  apiKey: 'test-key',
  tenantId: 'test-tenant',
  searchFallback: true,
};

function revokedEvent(
  event_id: string,
  skill_id = 'sk_1',
  slug = 'bad',
): SkillRevocationEvent {
  return {
    event_id,
    event_type: 'skill.revoked',
    emitted_at: '2026-07-15T01:00:00.000000Z',
    skill_id,
    slug,
    reason: 'security',
  };
}

function deprecatedEvent(event_id: string): SkillRevocationEvent {
  return {
    event_id,
    event_type: 'skill.deprecated',
    emitted_at: '2026-07-15T01:30:00.000000Z',
    skill_id: 'sk_soft',
    slug: 'soft',
    reason: 'superseded',
  };
}

describe('revocation delta poll — TA-revocation-delta-apply-1', () => {
  it('follows the opaque next_cursor verbatim until pages exhaust', async () => {
    const opaque = Buffer.from(
      JSON.stringify({ at: '2026-07-15T01:00:00.123456Z', id: 'evt_a' }),
    ).toString('base64');
    const { impl, calls } = fakeFetch([
      {
        status: 200,
        body: {
          since: '2026-07-15T00:00:00.000Z',
          until: '2026-07-15T06:00:00.000Z',
          count: 1,
          events: [revokedEvent('evt_a')],
          next_cursor: opaque,
        },
      },
      {
        status: 200,
        body: {
          since: '2026-07-15T01:00:00.123456Z',
          until: '2026-07-15T12:00:00.000Z',
          count: 1,
          events: [revokedEvent('evt_b', 'sk_2', 'worse')],
        },
      },
    ]);
    const client = new UpstreamClient({ config: CONFIG, fetchImpl: impl });

    const page1 = await client.syncRevocations('2026-07-15T00:00:00.000Z');
    expect(page1.next_cursor).toBe(opaque);
    const page2 = await client.syncRevocations(page1.next_cursor!);

    // Cursor passes through byte-identical (url-encoded), never truncated
    // to an ISO timestamp — truncation would re-include the boundary row.
    expect(calls[1]!.url).toBe(
      `https://api.skillsregistry.net/v1/sync/revocations?since=${encodeURIComponent(opaque)}`,
    );
    expect(page2.next_cursor).toBeUndefined();
    expect([...page1.events, ...page2.events].map((e) => e.event_id)).toEqual([
      'evt_a',
      'evt_b',
    ]);
  });
});

describe('revocation delta poll — TA-revocation-delta-apply-2', () => {
  it('stops cleanly on an empty page with no cursor', async () => {
    const { impl, calls } = fakeFetch([
      {
        status: 200,
        body: {
          since: '2026-07-15T00:00:00.000Z',
          until: '2026-07-15T00:00:00.000Z',
          count: 0,
          events: [],
        },
      },
    ]);
    const client = new UpstreamClient({ config: CONFIG, fetchImpl: impl });
    const page = await client.syncRevocations('2026-07-15T00:00:00.000Z');
    expect(page.events).toEqual([]);
    expect(page.next_cursor).toBeUndefined();
    expect(calls).toHaveLength(1);
  });
});

describe('revocation apply guards — TA-revocation-delta-apply-3', () => {
  it('dedupes a replayed event_id to a single apply, keeping first-seen order', () => {
    const a = revokedEvent('evt_a');
    const b = revokedEvent('evt_b', 'sk_2', 'worse');
    expect(
      dedupeRevocationEvents([a, b, { ...a }]).map((e) => e.event_id),
    ).toEqual(['evt_a', 'evt_b']);
  });
});

describe('revocation apply guards — TA-revocation-delta-apply-4', () => {
  it('never selects skill.deprecated for a hard-revoke apply', () => {
    const selected = selectRevocationsToApply([
      revokedEvent('evt_a'),
      deprecatedEvent('evt_soft'),
    ]);
    expect(selected.map((e) => e.event_id)).toEqual(['evt_a']);
    expect(selected.every((e) => e.event_type === 'skill.revoked')).toBe(true);
  });
});

describe('revocation apply guards — TA-revocation-delta-apply-5', () => {
  it('filters already-applied event_ids so a stale re-poll never un-revokes', () => {
    const applied = new Set(['evt_a']);
    const pending = filterUnappliedEvents(applied, [
      revokedEvent('evt_a'),
      revokedEvent('evt_b', 'sk_2', 'worse'),
    ]);
    expect(pending.map((e) => e.event_id)).toEqual(['evt_b']);
  });
});
