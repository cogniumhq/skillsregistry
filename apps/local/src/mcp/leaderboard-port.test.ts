// ══════════════════════════════════════════════════════════════════════════════
// McpLeaderboardProxy — adapter binding the MCP leaderboard port to the
// mothership proxy.
// ══════════════════════════════════════════════════════════════════════════════
//
// Covers: param projection (offset > 0 only; optional facet filters),
// air-gap collapse of `upstream_not_configured` into `[]`, passthrough of
// every other UpstreamError, and the envelope-unwrap guards (non-object,
// missing/non-array leaderboard → `[]`).
//
// ══════════════════════════════════════════════════════════════════════════════

import { describe, expect, it, vi } from 'vitest';
import type { LeaderboardEntry } from '@skillsregistry/mcp';
import { UpstreamError } from '../upstream-client/errors.js';
import type { UpstreamClient } from '../upstream-client/index.js';
import { McpLeaderboardProxy } from './leaderboard-port.js';

function makeUpstream(
  getLeaderboard: UpstreamClient['getLeaderboard'],
): { upstream: UpstreamClient; getLeaderboard: typeof getLeaderboard } {
  const upstream = { getLeaderboard } as unknown as UpstreamClient;
  return { upstream, getLeaderboard };
}

function entry(overrides: Partial<LeaderboardEntry> = {}): LeaderboardEntry {
  return {
    id: 'skill-1',
    slug: 'demo',
    name: 'Demo',
    skillType: 'atomic',
    authorHandle: null,
    authorType: 'human',
    score: 0.9,
    trustScore: 0.9,
    ...overrides,
  } as LeaderboardEntry;
}

describe('McpLeaderboardProxy.getLeaderboard', () => {
  it('projects limit/offset/facets into upstream params', async () => {
    const getLeaderboard = vi.fn(async () => ({ leaderboard: [entry()] }));
    const { upstream } = makeUpstream(getLeaderboard);
    const proxy = new McpLeaderboardProxy({ upstream });

    const out = await proxy.getLeaderboard('trust', {
      limit: 10,
      offset: 20,
      skillType: 'atomic',
      category: 'dev',
      ecosystem: 'npm',
    });

    expect(out).toHaveLength(1);
    expect(out[0]?.slug).toBe('demo');
    expect(getLeaderboard).toHaveBeenCalledWith('trust', {
      limit: 10,
      offset: 20,
      skill_type: 'atomic',
      category: 'dev',
      ecosystem: 'npm',
    });
  });

  it('omits offset when 0 and omits unset facet filters', async () => {
    const getLeaderboard = vi.fn(async () => ({ leaderboard: [] }));
    const { upstream } = makeUpstream(getLeaderboard);
    const proxy = new McpLeaderboardProxy({ upstream });

    await proxy.getLeaderboard('agents', { limit: 5, offset: 0 });

    expect(getLeaderboard).toHaveBeenCalledWith('agents', { limit: 5 });
  });

  it('collapses upstream_not_configured into an empty list (air-gap)', async () => {
    const getLeaderboard = vi.fn(async () => {
      throw new UpstreamError('upstream_not_configured', 'air-gap');
    });
    const { upstream } = makeUpstream(getLeaderboard);
    const proxy = new McpLeaderboardProxy({ upstream });

    await expect(
      proxy.getLeaderboard('trust', { limit: 5, offset: 0 }),
    ).resolves.toEqual([]);
  });

  it('rethrows non-air-gap UpstreamErrors (budget, rate-limit)', async () => {
    for (const code of ['budget_exhausted', 'rate_limited'] as const) {
      const getLeaderboard = vi.fn(async () => {
        throw new UpstreamError(code, 'unavailable');
      });
      const { upstream } = makeUpstream(getLeaderboard);
      const proxy = new McpLeaderboardProxy({ upstream });
      await expect(
        proxy.getLeaderboard('trust', { limit: 5, offset: 0 }),
      ).rejects.toMatchObject({ code });
    }
  });

  it('returns [] when the mothership body is not an object', async () => {
    for (const body of [null, undefined, 'nope', 42]) {
      const getLeaderboard = vi.fn(async () => body);
      const { upstream } = makeUpstream(getLeaderboard);
      const proxy = new McpLeaderboardProxy({ upstream });
      await expect(
        proxy.getLeaderboard('trust', { limit: 5, offset: 0 }),
      ).resolves.toEqual([]);
    }
  });

  it('returns [] when the leaderboard field is missing or not an array', async () => {
    for (const body of [{}, { leaderboard: 'nope' }, { leaderboard: null }]) {
      const getLeaderboard = vi.fn(async () => body);
      const { upstream } = makeUpstream(getLeaderboard);
      const proxy = new McpLeaderboardProxy({ upstream });
      await expect(
        proxy.getLeaderboard('trust', { limit: 5, offset: 0 }),
      ).resolves.toEqual([]);
    }
  });

  it('passes the unwrapped leaderboard array through verbatim', async () => {
    const rows = [entry({ slug: 'a' }), entry({ slug: 'b', id: 'skill-2' })];
    const getLeaderboard = vi.fn(async () => ({
      leaderboard: rows,
      extra: 'ignored',
    }));
    const { upstream } = makeUpstream(getLeaderboard);
    const proxy = new McpLeaderboardProxy({ upstream });

    await expect(
      proxy.getLeaderboard('agents', { limit: 2, offset: 0 }),
    ).resolves.toBe(rows);
  });
});
