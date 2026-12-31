// ══════════════════════════════════════════════════════════════════════════════
// upstream-revoked-write-through — L2 hermetic E2E pins for the upstream half
// of the revoked read guard. Design: docs/test-design/upstream-revoked-write-through.md
//
// The local-row revoked guard (#284, revoked-read-guard.md) covers rows the
// local table already holds. These pins cover the local-miss branch of
// `SkillsClient.getSkill`: the mothership body is returned verbatim and
// write-through-cached with a hardcoded `status='published'`, so a body the
// mothership marks `status:'revoked'` (sr `mapSkillRowToDetail` on the
// internal origin) is served 200 on REST + MCP and laundered into the local
// cache as published. TA-1..TA-4 are `it.fails` ratchets until the product
// guard lands (defect cogniumhq/skillsregistry#307); TA-5 controls are plain passing tests proving the guard must
// stay narrow. Hermetic: programmable fake Pool + stub UpstreamClient, no
// Postgres, no network.
// ══════════════════════════════════════════════════════════════════════════════

import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { getSkillTool } from '@skillsregistry/mcp';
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

/** Mothership SkillDetail body (internal-origin shape, `status` verbatim). */
function upstreamBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'mothership-uuid-evil',
    slug: 'evil-tool',
    name: 'Evil Tool',
    version: '1.1.0',
    source: 'publish',
    executionLayer: 'api',
    status: 'revoked',
    revokedReason: 'security',
    remediationMessage: 'Uninstall immediately; rotate exposed keys.',
    skillMd: 'SECRET-REVOKED-MARKDOWN',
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

describe('TA-upstream-revoked-write-through-1 — upstream revoked body is not servable', () => {
  it.fails('reads an upstream revoked body on local miss as not_found', async () => {
    const { pool } = makePool([{ rowCount: 0, rows: [] }]);
    const getSkill = vi.fn().mockResolvedValue(upstreamBody());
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

describe('TA-upstream-revoked-write-through-2 — REST maps upstream-revoked to 404', () => {
  it.fails('GET /v1/skills/:id returns 404 not_found and never leaks the revoked body', async () => {
    const { pool } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({
      getSkill: vi.fn().mockResolvedValue(upstreamBody()),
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
    expect(text).not.toContain('SECRET-REVOKED-MARKDOWN');
    expect(text).not.toContain('mothership-uuid-evil');
  });
});

describe('TA-upstream-revoked-write-through-3 — write-through never caches revoked as published', () => {
  it.fails('does not INSERT the revoked body with status published', async () => {
    const { pool, calls } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({
      getSkill: vi.fn().mockResolvedValue(upstreamBody()),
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

describe('TA-upstream-revoked-write-through-4 — MCP maps upstream-revoked to tool not-found', () => {
  it.fails('McpSkillLookup + get_skill return the not-found envelope (no resolvedSkillId)', async () => {
    const { pool } = makePool([
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [] },
    ]);
    const upstream = makeUpstream({
      getSkill: vi.fn().mockResolvedValue(upstreamBody()),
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
    const out = await getSkillTool.handler({ slug: 'evil-tool' }, ctx);
    expect(out.isError).toBe(true);
    expect(out.value).toEqual({ error: 'Skill not found', slug: 'evil-tool' });
    expect(out.resolvedSkillId).toBeUndefined();
  });
});

describe('TA-upstream-revoked-write-through-5 — controls: servable upstream bodies unchanged', () => {
  it('serves + caches an upstream published body verbatim', async () => {
    const body = upstreamBody({
      id: 'mothership-uuid-demo',
      slug: 'demo',
      name: 'Demo',
      status: 'published',
      revokedReason: null,
      remediationMessage: null,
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

  it('keeps an upstream deprecated (soft) body servable', async () => {
    const body = upstreamBody({
      id: 'mothership-uuid-soft',
      slug: 'soft-tool',
      name: 'Soft Tool',
      status: 'deprecated',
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
