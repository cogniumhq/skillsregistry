// ══════════════════════════════════════════════════════════════════════════════
// upstream-withheld-write-through — L2 hermetic E2E pins for the public-host
// half of the upstream revoked/withheld read guard. Design:
// docs/test-design/upstream-withheld-write-through.md (supersedes TA-6 of
// upstream-revoked-write-through.md).
//
// The internal-origin half (status:'revoked') is pinned in
// upstream-revoked-write-through.test.ts. This suite pins the shape a
// default-configured local node actually receives: `sr` presents withheld
// bodies verdict-free on its public hostnames (`api.skillsregistry.net` is
// both a PUBLIC_HOSTNAME in sr/src/middleware/public-guard.ts and the base
// URL documented in apps/local/src/config.ts), so a mothership-revoked or
// vulnerable skill arrives as status:'withheld' + listing.state:'withheld'
// with the full skillMd still attached. `SkillsClient.getSkill` returns that
// body verbatim and `writeThrough` caches it as 'published'. TA-1..TA-4 are
// `it.fails` ratchets until the product guard lands (defect
// cogniumhq/skillsregistry#307, which already names this shape); TA-5
// controls are plain passing tests proving the guard must stay narrow.
// Hermetic: programmable fake Pool + stub UpstreamClient, no Postgres,
// no network.
// ══════════════════════════════════════════════════════════════════════════════

import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { getSkillTool, getTrustBreakdownTool } from '@skillsregistry/mcp';
import type {
  McpAdapters,
  ResolvedMcpConfig,
  ToolContext,
} from '@skillsregistry/mcp';
import type { AppConfig } from '../config.js';
import { createApp } from '../index.js';
import { McpSkillLookup } from '../mcp/skill-lookup.js';
import type { AppServices } from '../services.js';
import { UpstreamError } from '../upstream-client/errors.js';
import type { UpstreamClient } from '../upstream-client/index.js';
import { SkillsClient } from './skills-client.js';

const SILENT_LOGGER = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

interface QueryCall {
  sql: string;
  params: unknown[];
}

/**
 * Pool answering a queue of results in order (same shape as
 * skills-client.test.ts `makePool`): local-miss SELECT, then the optional
 * write-through INSERT. Any extra query throws, so a test fails loudly if
 * the code under test starts issuing unexpected SQL.
 */
function makePool(
  results: Array<{ rowCount: number; rows: Record<string, unknown>[] }>,
): { pool: Pool; calls: QueryCall[] } {
  const calls: QueryCall[] = [];
  let idx = 0;
  const query = async (sql: string, params: unknown[]) => {
    calls.push({ sql, params });
    const step = results[idx++];
    if (step === undefined) {
      throw new Error(`unexpected extra query at index ${idx}: ${sql}`);
    }
    return step;
  };
  return { pool: { query } as unknown as Pool, calls };
}

function makeUpstream(overrides: Partial<UpstreamClient> = {}): UpstreamClient {
  return {
    getSkill: async () => {
      throw new UpstreamError('upstream_not_configured', 'air-gap');
    },
    ...overrides,
  } as unknown as UpstreamClient;
}

/**
 * Mothership SkillDetail body as emitted on a PUBLIC hostname
 * (`sr/src/presentation/public-listing.ts` `presentForPublicHost`):
 * status rewritten to 'withheld', `listing` attribution attached,
 * `revokedReason` nulled, neutral remediation — but `skillMd` KEPT.
 * Basis 'automated-scan' = the CWE-attributed withholding class.
 */
function withheldListing(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    state: 'withheld',
    basis: 'automated-scan',
    ruleId: 'CWE-78',
    phase: 'sast',
    engine: 'Cognium engine',
    scannedAt: '2026-12-31T00:00:00.000Z',
    appealUrl: 'https://skillsregistry.net/appeal',
    ...overrides,
  };
}

function upstreamWithheldBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'mothership-uuid-withheld',
    slug: 'evil-tool',
    name: 'Evil Tool',
    version: '1.1.0',
    source: 'publish',
    executionLayer: 'api',
    status: 'withheld',
    listing: withheldListing(),
    revokedReason: null,
    remediationMessage:
      'Listing withheld pending review. Scan 2026-12-31T00:00:00.000Z. Appeal: https://skillsregistry.net/appeal',
    remediationUrl: 'https://skillsregistry.net/appeal',
    skillMd: 'SECRET-WITHHELD-MARKDOWN',
    ...overrides,
  };
}

function buildConfig(): AppConfig {
  return {
    nodeEnv: 'test',
    http: { host: '0.0.0.0', port: 3000 },
    postgres: {
      connectionString: 'postgres://x',
      poolMax: 10,
      statementTimeoutMs: 30000,
    },
    admin: { token: 'test-admin-token' },
    artifact: { baseDir: '/tmp/artifacts' },
    budget: { refreshCron: '0 3 * * *', ttlSeconds: 93600 },
    embedder: {
      kind: 'ollama',
      url: 'http://localhost:11434',
      model: 'nomic-embed-text',
    },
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

const MCP_CONFIG: ResolvedMcpConfig = {
  serverName: 'sr',
  serverVersion: '1.0.0',
  canonicalOrigin: undefined,
  documentationUrl: undefined,
  openapiUrl: undefined,
  searchDefaultLimit: 10,
  searchMaxLimit: 50,
  searchQueryMax: 500,
  leaderboardDefaultLimit: 20,
  leaderboardMaxLimit: 100,
  batchMax: 20,
};

describe('TA-upstream-withheld-write-through-1 — upstream withheld body is not servable', () => {
  it.fails('reads an upstream withheld body on local miss as not_found', async () => {
    const { pool } = makePool([{ rowCount: 0, rows: [] }]);
    const getSkill = vi.fn().mockResolvedValue(upstreamWithheldBody());
    const upstream = makeUpstream({ getSkill });
    const client = new SkillsClient({ upstream, pool, logger: SILENT_LOGGER });

    await expect(client.getSkill('evil-tool')).rejects.toMatchObject({
      name: 'UpstreamError',
      code: 'not_found',
    });
    await expect(client.getSkill('evil-tool')).rejects.toThrow(/evil-tool/);
    expect(getSkill).toHaveBeenCalledWith('evil-tool');
  });
});

describe('TA-upstream-withheld-write-through-2 — REST maps upstream-withheld to 404', () => {
  it.fails('GET /v1/skills/:id returns 404 not_found and never leaks the withheld body', async () => {
    const { pool } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({
      getSkill: vi.fn().mockResolvedValue(upstreamWithheldBody()),
    });
    const skillsClient = new SkillsClient({
      upstream,
      pool,
      logger: SILENT_LOGGER,
    });
    const services = { skillsClient } as unknown as AppServices;
    const app = createApp(buildConfig(), pool, services);

    const res = await app.request('/v1/skills/evil-tool');
    expect(res.status).toBe(404);
    const body = (await res.clone().json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe('not_found');
    expect(body.error.message).toMatch(/evil-tool/);
    const text = await res.text();
    expect(text).not.toContain('SECRET-WITHHELD-MARKDOWN');
    expect(text).not.toContain('mothership-uuid-withheld');
  });
});

describe('TA-upstream-withheld-write-through-3 — write-through never caches withheld as published', () => {
  it.fails('does not INSERT the withheld body with status published', async () => {
    const { pool, calls } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({
      getSkill: vi.fn().mockResolvedValue(upstreamWithheldBody()),
    });
    const client = new SkillsClient({ upstream, pool, logger: SILENT_LOGGER });

    // The guard may reject before or after write-through; tolerate either
    // thrown error here — the pin is the cache write, asserted below.
    await client.getSkill('evil-tool').catch(() => undefined);

    const inserts = calls.filter((c) => /INSERT INTO skills/.test(c.sql));
    const publishedInserts = inserts.filter(
      (c) => /'published'/.test(c.sql) && c.params.includes('evil-tool'),
    );
    expect(publishedInserts).toHaveLength(0);
  });
});

describe('TA-upstream-withheld-write-through-4 — MCP maps upstream-withheld to tool not-found', () => {
  it.fails('McpSkillLookup + get_skill + get_trust_breakdown return the not-found envelope (no resolvedSkillId)', async () => {
    const { pool } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({
      getSkill: vi.fn().mockResolvedValue(upstreamWithheldBody()),
    });
    const skillsClient = new SkillsClient({
      upstream,
      pool,
      logger: SILENT_LOGGER,
    });
    const lookup = new McpSkillLookup({ skillsClient });

    await expect(lookup.getSkillBySlug('evil-tool', 'tenant-1')).resolves.toEqual({
      found: false,
    });

    const skills = { getSkillBySlug: lookup.getSkillBySlug.bind(lookup) };
    const adapters: Partial<McpAdapters> = {
      skills: skills as McpAdapters['skills'],
    };
    const ctx: ToolContext = {
      adapters: adapters as McpAdapters,
      config: MCP_CONFIG,
      tenantId: 'tenant-1',
    };

    const skillOut = await getSkillTool.handler({ slug: 'evil-tool' }, ctx);
    expect(skillOut.isError).toBe(true);
    expect(skillOut.value).toEqual({ error: 'Skill not found', slug: 'evil-tool' });
    expect(skillOut.resolvedSkillId).toBeUndefined();

    const trustOut = await getTrustBreakdownTool.handler({ slug: 'evil-tool' }, ctx);
    expect(trustOut.isError).toBe(true);
    expect(trustOut.value).toEqual({ error: 'Skill not found', slug: 'evil-tool' });
    expect(trustOut.resolvedSkillId).toBeUndefined();
  });
});

describe('TA-upstream-withheld-write-through-5 — controls: listed/servable upstream bodies unchanged', () => {
  it('serves + caches a public-host listed published body verbatim', async () => {
    const body = upstreamWithheldBody({
      id: 'mothership-uuid-demo',
      slug: 'demo',
      name: 'Demo',
      status: 'published',
      listing: withheldListing({ state: 'listed', basis: null, ruleId: null, phase: null }),
      revokedReason: null,
      remediationMessage: null,
      remediationUrl: null,
      skillMd: '# demo',
    });
    const { pool, calls } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({ getSkill: vi.fn().mockResolvedValue(body) });
    const client = new SkillsClient({ upstream, pool, logger: SILENT_LOGGER });

    const result = await client.getSkill('demo');
    expect(result.source).toBe('upstream');
    expect(result.skill).toBe(body);
    expect(calls[1]?.sql).toMatch(/INSERT INTO skills/);
    expect(calls[1]?.sql).toMatch(/'published'/);
    expect(calls[1]?.params).toContain('demo');
  });

  it('keeps an upstream deprecated (soft, no listing) body servable', async () => {
    const body = upstreamWithheldBody({
      id: 'mothership-uuid-soft',
      slug: 'soft-tool',
      name: 'Soft Tool',
      status: 'deprecated',
      listing: undefined,
      revokedReason: null,
      remediationMessage: null,
    });
    const { pool } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({ getSkill: vi.fn().mockResolvedValue(body) });
    const client = new SkillsClient({ upstream, pool, logger: SILENT_LOGGER });

    const result = await client.getSkill('soft-tool');
    expect(result.source).toBe('upstream');
    expect(result.skill).toBe(body);
  });
});
