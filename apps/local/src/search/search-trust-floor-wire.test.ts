// ══════════════════════════════════════════════════════════════════════════════
// TA-search-trust-floor-wire — REST + SearchService trust-floor wire contract
// ══════════════════════════════════════════════════════════════════════════════
//
// Hermetic L2: full Hono app (`createApp`, `app.request`) with a stub
// `SearchService`, plus the real `SearchService` project/forward seam with a
// stub `ConfidenceGate`. No Postgres, no network.
//
// Contract under test: `SearchRequestSchema` (`packages/contracts/src/
// upstream.ts`) documents `minTrust` (0..1, overrides appetite) and
// `allowVulnerable` (overrides appetite-derived default) as gateway fields
//; the domain `ConfidenceGate`/`FindSkillOptions` already honour them
// (see `confidence-gate.test.ts` "minTrust + allowVulnerable overrides").
// These cases pin the edges that used to DROP those fields silently (#293):
// a caller asking for `minTrust=0.9` was answered with the appetite default
// floor (balanced = 0.5) — a false-negative on the trust gate.

import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config.js';
import { createApp } from '../index.js';
import type { AppServices } from '../services.js';
import { SearchService } from './search-service.js';
import type { ConfidenceGate } from '@skillsregistry/domain/intelligence';
import type { NodeAfterResponse } from '../adapters/index.js';
import type { FindSkillResponse } from '@skillsregistry/domain/types';

// ── fixtures (mirrors routes/public.test.ts harness) ────────────────────────

function buildConfig(): AppConfig {
  return {
    nodeEnv: 'test',
    http: { host: '0.0.0.0', port: 3000 },
    postgres: { connectionString: 'postgres://x', poolMax: 10, statementTimeoutMs: 30000 },
    admin: { token: 'test-admin-token' },
    artifact: { baseDir: '/tmp/artifacts' },
    budget: { refreshCron: '0 3 * * *', ttlSeconds: 93600 },
    embedder: { kind: 'ollama', url: 'http://localhost:11434', model: 'nomic-embed-text' },
    upstream: null,
    search: {
      fusionMode: 'linear',
      tier1Threshold: undefined,
      tier2Threshold: undefined,
      deepSearchEnabled: false,
      rerankerEnabled: false,
      defaultAppetite: 'balanced',
      circuitBreakerThreshold: 3,
      circuitBreakerCooldownMs: 30000,
      cacheTtlTier1: 3600,
      cacheTtlTier2: 1800,
      cacheTtlTier3: 600,
    },
    log: { level: 'info', format: 'json', requestIdHeader: 'X-Request-Id' },
  };
}

function fakePool(): Pool {
  return { query: async () => ({ rows: [{ '?column?': 1 }] }) } as unknown as Pool;
}

function makeWireResponse() {
  return {
    skills: [{
      id: 'skill-1', name: 'demo', slug: 'demo', version: '1.0.0',
      description: 'a demo skill', trustScore: 0.8, verificationTier: 'B' as const,
      trustBadge: null, status: 'published' as const, executionLayer: 'sandboxed' as const,
      capabilitiesRequired: [], skillType: 'canonical' as const, runtimeEnv: 'api' as const,
      visibility: 'public' as const, runCount: 0, score: 0.9, matchSource: 'vector' as const,
      shareUrl: 'https://example.com/demo', publisherKeyId: null,
      signatureVerifiedAt: null, signatureFailureReason: null, source: 'local' as const,
      category: null,
    }],
    meta: { tier: 1 as const, confidence: 0.9, signals: [], latencyMs: 42, source: 'local' as const, cached: false, deepSearchUsed: false },
  };
}

function makeDomain(): FindSkillResponse {
  return {
    results: [], confidence: 'high', enriched: false,
    meta: { matchSources: ['vector'], latencyMs: 1, tier: 1, cacheHit: false, llmInvoked: false },
  } as unknown as FindSkillResponse;
}

// ── TA-1 / TA-2: REST edge forwards minTrust / allowVulnerable ──────────────
// Expected (contract): ?minTrust=0.9 reaches SearchService.search opts, and
// out-of-range values are 400 bad_request (parity with limit/appetite).

describe('TA-search-trust-floor-wire — REST GET /v1/search trust floor', () => {
  it('TA-1 forwards ?minTrust=0.9 in SearchOptions to SearchService', async () => {
    const search = vi.fn().mockResolvedValue(makeWireResponse());
    const services = { searchService: { search } } as unknown as AppServices;
    const app = createApp(buildConfig(), fakePool(), services);
    const res = await app.request('/v1/search?q=hi&minTrust=0.9');
    expect(res.status).toBe(200);
    expect(search.mock.calls[0]![1]).toMatchObject({ minTrust: 0.9 });
  });

  it('TA-2 forwards ?allowVulnerable=false and rejects ?minTrust=2 with 400', async () => {
    const search = vi.fn().mockResolvedValue(makeWireResponse());
    const services = { searchService: { search } } as unknown as AppServices;
    const app = createApp(buildConfig(), fakePool(), services);

    const ok = await app.request('/v1/search?q=hi&allowVulnerable=false');
    expect(ok.status).toBe(200);
    expect(search.mock.calls[0]![1]).toMatchObject({ allowVulnerable: false });

    const bad = await app.request('/v1/search?q=hi&minTrust=2');
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as { error: { code: string } };
    expect(body.error.code).toBe('bad_request');
  });
});

// ── TA-3: SearchService seam forwards the fields to the gate ───────────────
// The gate's override logic (confidence-gate.ts: minTrust ?? appetite) only
// fires when search() copies both fields into gateOptions. Assert the gate
// receives them verbatim.

describe('TA-search-trust-floor-wire — SearchService → gate forwarding', () => {
  it('TA-3 forwards minTrust + allowVulnerable verbatim to ConfidenceGate.findSkill', async () => {
    const findSkill = vi.fn(async () => makeDomain());
    const gate = { findSkill } as unknown as ConfidenceGate;
    const after = {} as unknown as NodeAfterResponse;
    const svc = new SearchService({ gate, afterResponse: after });
    await svc.search('q', {
      tenantId: 'local', appetite: 'balanced', minTrust: 0.9, allowVulnerable: false,
    });
    expect(findSkill.mock.calls[0]![2]).toMatchObject({ minTrust: 0.9, allowVulnerable: false });
  });
});
