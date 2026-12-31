// ══════════════════════════════════════════════════════════════════════════════
// services-coverage — hermetic wiring tests for `buildAppServices` /
// `closeAppServices` (the composition root).
//
// The factory is the boot-time seam every route trusts: it provisions the
// kv_store table, rejects the not-yet-supported upstream embedder before
// any network probe, and wires air-gap vs configured upstream clients.
// These tests pin that behaviour with a stub pg pool and a stubbed Ollama
// factory — no Postgres, no Ollama, no mothership.
// ══════════════════════════════════════════════════════════════════════════════

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from './config.js';
import { createSilentLogger } from './logging/index.js';

const { createOllamaEmbedderMock } = vi.hoisted(() => ({
  createOllamaEmbedderMock: vi.fn(),
}));

vi.mock('./adapters/ollama-embedder.js', () => ({
  createOllamaEmbedder: createOllamaEmbedderMock,
}));

import {
  buildAppServices,
  closeAppServices,
  type AppServices,
} from './services.js';

const DIM = 3;

function fakeEmbedder() {
  return {
    identity: { id: `test-model@ollama-${DIM}`, dim: DIM },
    embed: vi.fn(async () => Float32Array.from([0.1, 0.2, 0.3])),
    embedBatch: vi.fn(async (texts: readonly string[]) =>
      texts.map(() => Float32Array.from([0.1, 0.2, 0.3])),
    ),
  };
}

function buildConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    http: { host: '127.0.0.1', port: 0 },
    postgres: {
      connectionString: 'postgres://user:pass@localhost:5432/local',
      poolMax: 2,
      statementTimeoutMs: 5000,
    },
    admin: { token: 'test-admin-token', requireTokenAlways: false },
    artifact: { baseDir: mkdtempSync(join(tmpdir(), 'sr-services-')) },
    budget: { refreshCron: '0 3 * * *', ttlSeconds: 93600 },
    embedder: {
      kind: 'ollama',
      url: 'http://localhost:11434',
      model: 'test-model',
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
    log: { level: 'silent', format: 'json', requestIdHeader: 'X-Request-Id' },
    mcp: {
      serverName: 'skillsregistry-local',
      serverVersion: '1.2.0',
      canonicalOrigin: undefined,
      documentationUrl: undefined,
      openapiUrl: undefined,
      searchDefaultLimit: 10,
      searchMaxLimit: 50,
      searchQueryMax: 500,
      leaderboardDefaultLimit: 20,
      leaderboardMaxLimit: 100,
      batchMax: 20,
      invocationArgsMaxChars: 4096,
    },
    ...overrides,
  };
}

function stubPool(opts: { failDdl?: boolean } = {}): {
  pool: Pool;
  queries: string[];
} {
  const queries: string[] = [];
  const pool = {
    query: async (text: string) => {
      queries.push(text);
      if (opts.failDdl && text.includes('CREATE TABLE IF NOT EXISTS kv_store')) {
        throw new Error('permission denied for schema public');
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;
  return { pool, queries };
}

beforeEach(() => {
  createOllamaEmbedderMock.mockReset();
  createOllamaEmbedderMock.mockResolvedValue(fakeEmbedder());
});

describe('buildAppServices', () => {
  it('wires the full graph in air-gap mode and provisions the kv_store table first', async () => {
    const { pool, queries } = stubPool();
    const logger = createSilentLogger();
    const services = await buildAppServices(buildConfig(), pool, logger);

    // DDL is the first pool statement (boot step 3a precedes every adapter).
    expect(queries[0]).toContain('CREATE TABLE IF NOT EXISTS kv_store');
    expect(createOllamaEmbedderMock).toHaveBeenCalledWith({
      url: 'http://localhost:11434',
      model: 'test-model',
    });

    expect(services.logger).toBe(logger);
    expect(services.kv).toBeDefined();
    expect(services.embedQueue).toBeDefined();
    expect(services.scanQueue).toBeDefined();
    expect(services.artifact).toBeDefined();
    expect(services.afterResponse).toBeDefined();
    expect(services.embedder.identity).toEqual({
      id: 'test-model@ollama-3',
      dim: DIM,
    });
    // Air-gap: every upstream method surfaces upstream_not_configured.
    expect(services.upstream.isAirGapped).toBe(true);
    expect(services.upstream.circuitState).toBe('closed');
    expect(services.trustClient).toBeDefined();
    expect(services.budgetMeter).toBeDefined();
    expect(services.migrationClient).toBeDefined();
    expect(services.skillsClient).toBeDefined();
    expect(services.searchService).toBeDefined();
    expect(services.mcpAdapters).toBeDefined();
    expect(services.mcpConfig.serverName).toBe('skillsregistry-local');
    expect(services.mcpConfig.serverVersion).toBe('1.2.0');

    // Air-gap budget meter: refresh + getCached are no-ops.
    await expect(services.budgetMeter.refresh()).resolves.toBeNull();
    await expect(services.budgetMeter.getCached()).resolves.toBeNull();
    await closeAppServices(services);
  });

  it('rejects EMBEDDER=upstream at boot without probing Ollama', async () => {
    const { pool, queries } = stubPool();
    await expect(
      buildAppServices(
        buildConfig({ embedder: { kind: 'upstream' } }),
        pool,
        createSilentLogger(),
      ),
    ).rejects.toThrow(/EMBEDDER=upstream is not yet supported/);
    // The kv DDL still ran first (step 3a), but no embedder probe was made.
    expect(queries[0]).toContain('kv_store');
    expect(createOllamaEmbedderMock).not.toHaveBeenCalled();
  });

  it('surfaces an Ollama probe failure instead of returning a half-wired graph', async () => {
    createOllamaEmbedderMock.mockRejectedValueOnce(
      new Error('[ollama-embedder] probe returned empty vector for model=test-model'),
    );
    const { pool } = stubPool();
    await expect(
      buildAppServices(buildConfig(), pool, createSilentLogger()),
    ).rejects.toThrow(/empty vector/);
  });

  it('surfaces a kv_store provisioning failure before building adapters', async () => {
    const { pool } = stubPool({ failDdl: true });
    await expect(
      buildAppServices(buildConfig(), pool, createSilentLogger()),
    ).rejects.toThrow(/permission denied/);
    expect(createOllamaEmbedderMock).not.toHaveBeenCalled();
  });

  it('rejects a relative artifact baseDir at construction (fail fast)', async () => {
    const { pool } = stubPool();
    await expect(
      buildAppServices(
        buildConfig({ artifact: { baseDir: 'relative/artifacts' } }),
        pool,
        createSilentLogger(),
      ),
    ).rejects.toThrow(/baseDir must be an absolute path/);
  });

  it('wires a configured upstream: not air-gapped, meter tenant-scoped', async () => {
    const { pool } = stubPool();
    const services = await buildAppServices(
      buildConfig({
        upstream: {
          baseUrl: 'https://api.example.test',
          apiKey: 'sk_test',
          tenantId: 'tenant-1',
          searchFallback: false,
        },
      }),
      pool,
      createSilentLogger(),
    );
    expect(services.upstream.isAirGapped).toBe(false);
    expect(services.upstream.circuitState).toBe('closed');
    await closeAppServices(services);
  });

  it('builds two independent graphs (no shared queue singletons)', async () => {
    const a = await buildAppServices(buildConfig(), stubPool().pool, createSilentLogger());
    const b = await buildAppServices(buildConfig(), stubPool().pool, createSilentLogger());
    expect(a.embedQueue).not.toBe(b.embedQueue);
    expect(a.scanQueue).not.toBe(b.scanQueue);
    expect(a.kv).not.toBe(b.kv);
    await closeAppServices(a);
    await closeAppServices(b);
  });
});

describe('closeAppServices', () => {
  it('stops the budget meter and is safe to call repeatedly', async () => {
    const services = await buildAppServices(
      buildConfig(),
      stubPool().pool,
      createSilentLogger(),
    );
    const stop = vi.spyOn(services.budgetMeter, 'stop');
    await closeAppServices(services);
    await closeAppServices(services);
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('is a no-op for a bare services stub that never started its meter', async () => {
    const stop = vi.fn();
    const bare = { budgetMeter: { stop } } as unknown as AppServices;
    await closeAppServices(bare);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
