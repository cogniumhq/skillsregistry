import type { TrustScoreResponse } from '@skillsregistry/contracts';
import type { KvAdapter } from '@skillsregistry/domain/adapters';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TrustClient,
  budgetKey,
  parseBudgetSnapshot,
  type BudgetSnapshot,
  type TrustClientLogger,
} from './trust-client.js';
import type { UpstreamClient } from './upstream-client/index.js';

const TENANT = 'tenant-abc';

const OK_RESPONSE: TrustScoreResponse = {
  skill_id: 'skill-42',
  trust_score: 0.87,
  trust_tier: 'A',
  trust_breakdown: { safety: 0.9, quality: 0.85 },
  scored_at: '2026-06-28T12:00:00.000Z',
  tokens_consumed: 150,
};

class InMemoryKv implements KvAdapter {
  readonly store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

function fakePool(rowCount = 1): Pool {
  return {
    query: async () => ({ rows: [], rowCount }),
  } as unknown as Pool;
}

function fakeUpstream(impl: () => Promise<TrustScoreResponse>): UpstreamClient {
  return { trustScore: impl } as unknown as UpstreamClient;
}

function silentLogger(): TrustClientLogger & {
  warns: Array<{ msg: string; meta?: Record<string, unknown> }>;
} {
  const warns: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
  return {
    info: () => {},
    warn: (msg, meta) => warns.push({ msg, ...(meta !== undefined ? { meta } : {}) }),
    error: () => {},
    warns,
  };
}

function snapshot(overrides: Partial<BudgetSnapshot> = {}): BudgetSnapshot {
  return {
    tenantId: TENANT,
    plan: 'starter',
    tokensTotal: 10_000,
    tokensRemaining: 5_000,
    tokensResetAt: '2026-07-01T00:00:00.000Z',
    lowBalance: false,
    cachedAt: '2026-06-28T10:00:00.000Z',
    ...overrides,
  };
}

describe('TrustClient.score — kv write failure is best-effort', () => {
  it('warns and still returns the deducted budget when kv.put throws', async () => {
    const kv = new InMemoryKv();
    kv.store.set(budgetKey(TENANT), JSON.stringify(snapshot()));
    const failingKv: KvAdapter = {
      get: (key) => kv.get(key),
      put: async () => {
        throw new Error('disk full');
      },
      delete: (key) => kv.delete(key),
    };
    const log = silentLogger();
    const client = new TrustClient({
      upstream: fakeUpstream(async () => OK_RESPONSE),
      kv: failingKv,
      pool: fakePool(1),
      tenantId: TENANT,
      logger: log,
    });

    const result = await client.score({ skill_id: 'skill-42' });

    expect(result.response).toEqual(OK_RESPONSE);
    expect(result.budget?.tokensRemaining).toBe(4_850);
    expect(log.warns.some((w) => w.msg.includes('kv write failed'))).toBe(true);
    expect(log.warns.find((w) => w.msg.includes('kv write failed'))?.meta).toMatchObject({
      tenantId: TENANT,
      error: 'disk full',
    });
  });

  it('marks lowBalance true when tokensTotal is 0 after a deduction', async () => {
    const kv = new InMemoryKv();
    kv.store.set(
      budgetKey(TENANT),
      JSON.stringify(snapshot({ tokensTotal: 0, tokensRemaining: 100, lowBalance: false })),
    );
    const client = new TrustClient({
      upstream: fakeUpstream(async () => OK_RESPONSE),
      kv,
      pool: fakePool(1),
      tenantId: TENANT,
    });

    const result = await client.score({ skill_id: 'skill-42' });

    expect(result.budget?.tokensRemaining).toBe(0);
    expect(result.budget?.lowBalance).toBe(true);
  });
});

describe('parseBudgetSnapshot — shape guard branches', () => {
  it.each([
    ['null', 'null'],
    ['a JSON string', JSON.stringify('hello')],
    ['a JSON number', '42'],
    ['a JSON boolean', 'true'],
  ])('returns null for %s payloads', (_label, raw) => {
    const log = silentLogger();
    expect(parseBudgetSnapshot(raw, log)).toBeNull();
    expect(log.warns.some((w) => w.msg.includes('shape mismatch'))).toBe(true);
  });

  it('returns null when a required field has the wrong type', () => {
    const log = silentLogger();
    const raw = JSON.stringify({ ...snapshot(), tokensTotal: '10000' });
    expect(parseBudgetSnapshot(raw, log)).toBeNull();
    expect(log.warns.some((w) => w.msg.includes('shape mismatch'))).toBe(true);
  });

  it('returns null without a logger on malformed JSON (never throws)', () => {
    expect(parseBudgetSnapshot('{broken')).toBeNull();
  });

  it('returns the parsed snapshot for a well-formed payload', () => {
    expect(parseBudgetSnapshot(JSON.stringify(snapshot()))).toEqual(snapshot());
  });
});

describe('TrustClient — default console logger', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('routes kv-read failure through console.warn by default', async () => {
    const kv = {
      get: async () => {
        throw new Error('read boom');
      },
      put: async () => {},
      delete: async () => {},
    } as KvAdapter;
    const client = new TrustClient({
      upstream: fakeUpstream(async () => OK_RESPONSE),
      kv,
      pool: fakePool(1),
      tenantId: TENANT,
    });

    expect(await client.getCachedBudget()).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('[trust-client]');
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('kv read failed');
  });

  it('routes persist failure through console.error by default', async () => {
    const pool = {
      query: async () => {
        throw new Error('db down');
      },
    } as unknown as Pool;
    const client = new TrustClient({
      upstream: fakeUpstream(async () => OK_RESPONSE),
      kv: new InMemoryKv(),
      pool,
      tenantId: TENANT,
    });

    const result = await client.score({ skill_id: 'skill-42' });
    expect(result.response).toEqual(OK_RESPONSE);
    expect(errorSpy).toHaveBeenCalled();
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('[trust-client]');
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('persist failed');
  });

  it('routes a missing skills row through console.warn by default', async () => {
    const client = new TrustClient({
      upstream: fakeUpstream(async () => OK_RESPONSE),
      kv: new InMemoryKv(),
      pool: fakePool(0),
      tenantId: TENANT,
    });

    await client.score({ skill_id: 'skill-42' });
    expect(warnSpy).toHaveBeenCalled();
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('persist: no local skills row');
  });
});
