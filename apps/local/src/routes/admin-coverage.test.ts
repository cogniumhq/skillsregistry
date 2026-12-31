// ══════════════════════════════════════════════════════════════════════════════
// admin-coverage — error-path coverage for the admin router's uncovered
// branches: PATCH body/resolution failures, the migrate/publish door's
// error mapping, and deep-health probe fallbacks.
//
// Complements admin.test.ts (happy paths + DELETE matrix) and
// routing.test.ts (wire-up). Every assertion pins an operator-visible
// outcome: status code, error code, and that no mutation reached the pool
// where the handler must refuse before touching data.
// ══════════════════════════════════════════════════════════════════════════════

import { Hono } from 'hono';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { SCHEMA_VERSION } from '@skillsregistry/schema';
import type { AppServices } from '../services.js';
import { UpstreamError } from '../upstream-client/errors.js';
import { createAdminRoutes } from './admin.js';

const ADMIN_TOKEN = 'test-admin-token';
const BEARER = { Authorization: `Bearer ${ADMIN_TOKEN}` };
const ROW_A = { id: '11111111-1111-1111-1111-111111111111', slug: 'alpha', version: '1.0.0' };

function mount(services: AppServices, pool: Pool): Hono {
  const app = new Hono();
  app.route(
    '/v1',
    createAdminRoutes(services, { token: ADMIN_TOKEN, requireTokenAlways: false }, pool),
  );
  return app;
}

/**
 * Pool double that records statements and lets each test script the
 * resolve / update / delete / coverage answers independently.
 * `updateRows: undefined` means "UPDATE returns no row" (the
 * resolve-then-vanished race the PATCH handler maps to 404).
 */
interface PoolScript {
  resolve?: Array<{ id: string; slug: string; version: string }>;
  update?: unknown[];
  coverageRows?: Array<{ published: string; embedded: string }>;
  coverageError?: unknown;
  deleteError?: unknown;
  failUpdate?: unknown;
}

function scriptedPool(script: PoolScript = {}): {
  pool: Pool;
  statements: string[];
  calls: Array<{ text: string; values: unknown[] }>;
} {
  const statements: string[] = [];
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const query = async (sql: string, values: unknown[] = []) => {
    const text = String(sql);
    statements.push(text.trim().split('\n')[0]?.trim() ?? text);
    calls.push({ text, values });
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(text)) return { rows: [] };
    if (text.includes('COUNT(DISTINCT s.id)')) {
      if (script.coverageError !== undefined) throw script.coverageError;
      return { rows: script.coverageRows ?? [{ published: '0', embedded: '0' }] };
    }
    if (text.includes('FROM skill_embeddings')) {
      return { rows: [{ c: '0' }] };
    }
    if (text.includes('DELETE FROM skills')) {
      if (script.deleteError !== undefined) throw script.deleteError;
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('UPDATE skills')) {
      if (script.failUpdate !== undefined) throw script.failUpdate;
      return { rows: script.update ?? [] };
    }
    if (text.includes('FROM skills')) {
      return { rows: script.resolve ?? [ROW_A] };
    }
    if (text.includes('schema_migrations')) {
      return { rows: [{ v: SCHEMA_VERSION }] };
    }
    return { rows: [{ '?column?': 1 }] };
  };
  const client = { query, release: () => undefined };
  return {
    pool: { query, connect: async () => client } as unknown as Pool,
    statements,
    calls,
  };
}

function healthyServices(overrides: Record<string, unknown> = {}): AppServices {
  return {
    embedder: {
      embed: async () => new Float32Array(4),
      identity: { id: 'nomic-embed@ollama-4', dim: 4 },
    },
    upstream: { isAirGapped: false, circuitState: 'closed' },
    budgetMeter: { getCached: async () => null, refresh: async () => null },
    skillsClient: {
      reindexMissingEmbeddings: async () => ({ examined: 0, indexed: 0, failed: 0, errors: [] }),
    },
    migrationClient: {
      publish: async () => ({
        skill_id: 'moth-1',
        slug: 'alpha',
        version: '1.0.0',
        status: 'published',
        published_at: '2026-06-28T12:00:00.000Z',
        url: 'https://api.example.test/v1/skills/moth-1',
      }),
    },
    ...overrides,
  } as unknown as AppServices;
}

const patch = (app: Hono, path: string, body: string) =>
  app.request(path, {
    method: 'PATCH',
    headers: { ...BEARER, 'content-type': 'application/json' },
    body,
  });

// ── PATCH /v1/admin/skills/:id — refusal paths ─────────────────────────────

describe('PATCH /v1/admin/skills/:id refusals', () => {
  it('returns 400 bad_request for a non-JSON body without touching the pool', async () => {
    const { pool, statements } = scriptedPool();
    const app = mount(healthyServices(), pool);
    const res = await patch(app, '/v1/admin/skills/alpha', 'not json{');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('bad_request');
    expect(body.error.message).toBe('body must be JSON');
    expect(statements.some((s) => s.includes('FROM skills'))).toBe(false);
  });

  it('returns 409 conflict (not 200) for an ambiguous slug with versions listed', async () => {
    const rows = [
      { id: 'id-1', slug: 'alpha', version: '2.0.0' },
      { id: 'id-2', slug: 'alpha', version: '1.0.0' },
    ];
    const { pool, statements } = scriptedPool({ resolve: rows });
    const app = mount(healthyServices(), pool);
    const res = await patch(app, '/v1/admin/skills/alpha', JSON.stringify({ status: 'archived' }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      error: { code: string; detail: { versions: string[] } };
    };
    expect(body.error.code).toBe('conflict');
    expect(body.error.detail.versions).toEqual(['2.0.0', '1.0.0']);
    expect(statements.some((s) => s.includes('UPDATE skills'))).toBe(false);
  });

  it('narrows an ambiguous slug with ?version= and updates only that row', async () => {
    const updateRow = {
      id: 'id-2',
      slug: 'alpha',
      version: '1.0.0',
      status: 'archived',
      deprecated_at: null,
    };
    const { pool, calls } = scriptedPool({
      resolve: [{ id: 'id-2', slug: 'alpha', version: '1.0.0' }],
      update: [updateRow],
    });
    const app = mount(healthyServices(), pool);
    const res = await patch(
      app,
      '/v1/admin/skills/alpha?version=1.0.0',
      JSON.stringify({ status: 'archived' }),
    );
    expect(res.status).toBe(200);
    const resolveCall = calls.find((c) => c.text.includes('FROM skills'));
    // The version filter must be forwarded as $2, not dropped.
    expect(resolveCall?.values).toEqual(['alpha', '1.0.0']);
    const updateCall = calls.find((c) => c.text.includes('UPDATE skills'));
    expect(updateCall?.values).toEqual(['id-2', 'archived']);
  });

  it('returns 404 when the UPDATE returns no row (row vanished mid-request)', async () => {
    const { pool } = scriptedPool({ resolve: [ROW_A], update: [] });
    const app = mount(healthyServices(), pool);
    const res = await patch(app, '/v1/admin/skills/alpha', JSON.stringify({ status: 'archived' }));
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('not_found');
  });

  it('surfaces a pool failure on UPDATE as 500 internal_error without a misleading 200', async () => {
    const { pool } = scriptedPool({
      resolve: [ROW_A],
      failUpdate: new Error('connection terminated'),
    });
    const app = mount(healthyServices(), pool);
    const res = await patch(app, '/v1/admin/skills/alpha', JSON.stringify({ status: 'archived' }));
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('internal_error');
    expect(body.error.message).toContain('status update failed');
    expect(body.error.message).toContain('connection terminated');
  });

  it('clears deprecated_at when transitioning back out of deprecated (Date renders ISO)', async () => {
    const updateRow = {
      id: ROW_A.id,
      slug: 'alpha',
      version: '1.0.0',
      status: 'published',
      deprecated_at: new Date('2026-09-01T00:00:00.000Z'),
    };
    const { pool } = scriptedPool({ resolve: [ROW_A], update: [updateRow] });
    const app = mount(healthyServices(), pool);
    const res = await patch(app, '/v1/admin/skills/alpha', JSON.stringify({ status: 'published' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; deprecatedAt: string };
    expect(body.status).toBe('published');
    expect(body.deprecatedAt).toBe('2026-09-01T00:00:00.000Z');
  });
});

// ── POST /v1/migrate/publish — the migration door ──────────────────────────

describe('POST /v1/migrate/publish', () => {
  it('returns 400 when skill_id is missing or whitespace-only and never calls the client', async () => {
    const publish = vi.fn(async () => {
      throw new Error('must not be called');
    });
    const services = healthyServices({ migrationClient: { publish } });
    const app = mount(services, scriptedPool().pool);

    const missing = await app.request('/v1/migrate/publish', { method: 'POST', headers: BEARER });
    expect(missing.status).toBe(400);
    const ws = await app.request('/v1/migrate/publish?skill_id=%20%20', {
      method: 'POST',
      headers: BEARER,
    });
    expect(ws.status).toBe(400);
    const body = (await ws.json()) as { error: { message: string } };
    expect(body.error.message).toContain('skill_id');
    expect(publish).not.toHaveBeenCalled();
  });

  it('returns 200 with the mothership response on success', async () => {
    const app = mount(healthyServices(), scriptedPool().pool);
    const res = await app.request(`/v1/migrate/publish?skill_id=${ROW_A.id}`, {
      method: 'POST',
      headers: BEARER,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { skill_id: string; status: string };
    expect(body.skill_id).toBe('moth-1');
    expect(body.status).toBe('published');
  });

  it.each([
    ['not_found' as const, 404],
    ['bad_request' as const, 400],
    ['upstream_not_configured' as const, 503],
    ['budget_exhausted' as const, 402],
  ])('maps UpstreamError %s to HTTP %s verbatim', async (code, status) => {
    const services = healthyServices({
      migrationClient: {
        publish: async () => {
          throw new UpstreamError(code, `${code} detail`);
        },
      },
    });
    const app = mount(services, scriptedPool().pool);
    const res = await app.request(`/v1/migrate/publish?skill_id=${ROW_A.id}`, {
      method: 'POST',
      headers: BEARER,
    });
    expect(res.status).toBe(status);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe(code);
  });

  it('maps an unexpected Error from the migration client to 500 internal_error', async () => {
    const services = healthyServices({
      migrationClient: {
        publish: async () => {
          throw new Error('disk full while staging manifest');
        },
      },
    });
    const app = mount(services, scriptedPool().pool);
    const res = await app.request(`/v1/migrate/publish?skill_id=${ROW_A.id}`, {
      method: 'POST',
      headers: BEARER,
    });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('internal_error');
    expect(body.error.message).toContain('migration failed');
    expect(body.error.message).toContain('disk full');
  });

  it('stringifies a non-Error throw from the migration client instead of crashing', async () => {
    const services = healthyServices({
      migrationClient: {
        publish: async () => {
          // eslint-disable-next-line no-throw-literal
          throw 'plain string failure';
        },
      },
    });
    const app = mount(services, scriptedPool().pool);
    const res = await app.request(`/v1/migrate/publish?skill_id=${ROW_A.id}`, {
      method: 'POST',
      headers: BEARER,
    });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toContain('plain string failure');
  });

  it('requires the bearer token (migration door is behind the same guard)', async () => {
    const publish = vi.fn(async () => ({ skill_id: 'x' }));
    const app = mount(
      healthyServices({ migrationClient: { publish } }),
      scriptedPool().pool,
    );
    const res = await app.request(`/v1/migrate/publish?skill_id=${ROW_A.id}`, { method: 'POST' });
    expect(res.status).toBe(401);
    expect(publish).not.toHaveBeenCalled();
  });
});

// ── DELETE fallbacks ───────────────────────────────────────────────────────

describe('DELETE /v1/admin/skills/:id fallbacks', () => {
  it('maps a foreign-key violation without constraint/table detail to nulls, still 409', async () => {
    const fkErr = Object.assign(new Error('violates foreign key'), { code: '23503' });
    const { pool } = scriptedPool({ resolve: [ROW_A], deleteError: fkErr });
    const app = mount(healthyServices(), pool);
    const res = await app.request('/v1/admin/skills/alpha', { method: 'DELETE', headers: BEARER });
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      error: { detail: { constraint: unknown; table: unknown } };
    };
    expect(body.error.detail.constraint).toBeNull();
    expect(body.error.detail.table).toBeNull();
  });

  it('returns embeddingsRemoved=0 when the count query returns no row', async () => {
    const statements: string[] = [];
    const client = {
      query: async (sql: string) => {
        const text = String(sql);
        statements.push(text);
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(text)) return { rows: [] };
        if (text.includes('COUNT(*)::text AS c FROM skill_embeddings')) return { rows: [] };
        if (text.includes('DELETE FROM skills')) return { rows: [], rowCount: 1 };
        if (text.includes('FROM skills')) return { rows: [ROW_A] };
        return { rows: [] };
      },
      release: () => undefined,
    };
    const pool = {
      query: client.query,
      connect: async () => client,
    } as unknown as Pool;
    const app = mount(healthyServices(), pool);
    const res = await app.request('/v1/admin/skills/alpha', { method: 'DELETE', headers: BEARER });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { embeddingsRemoved: number };
    expect(body.embeddingsRemoved).toBe(0);
  });
});

// ── GET /v1/admin/health probe fallbacks ───────────────────────────────────

describe('GET /v1/admin/health probe fallbacks', () => {
  it('nulls coverage (searchIndex unknown) when the coverage probe throws; unknown alone does not degrade the aggregate', async () => {
    const { pool } = scriptedPool({ coverageError: new Error('relation missing') });
    const app = mount(healthyServices(), pool);
    const res = await app.request('/v1/admin/health', { headers: BEARER });
    // Aggregate gates on searchIndex.status !== 'degraded' (admin.ts), so an
    // 'unknown' coverage read keeps 200 while still surfacing null + unknown
    // in the body for the operator. Pinning that contract explicitly.
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      embeddingCoverage: unknown;
      checks: { searchIndex: { status: string } };
    };
    expect(body.embeddingCoverage).toBeNull();
    expect(body.checks.searchIndex.status).toBe('unknown');
  });

  it('reports zero coverage (ok aggregate) when the coverage query returns no row', async () => {
    const { pool } = scriptedPool({ coverageRows: [] });
    const app = mount(healthyServices(), pool);
    const res = await app.request('/v1/admin/health', { headers: BEARER });
    // 0 published / 0 embedded is a healthy empty catalog, not degraded.
    expect(res.status).toBe(200);
    const body = (await res.json()) as { embeddingCoverage: unknown };
    expect(body.embeddingCoverage).toEqual({ published: 0, embedded: 0 });
  });

  it('defaults non-numeric coverage counts to 0 instead of NaN', async () => {
    const { pool } = scriptedPool({
      coverageRows: [{ published: 'NaN-ish', embedded: 'NaN-ish' }],
    });
    const app = mount(healthyServices(), pool);
    const res = await app.request('/v1/admin/health', { headers: BEARER });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { embeddingCoverage: { published: number } };
    expect(body.embeddingCoverage.published).toBe(0);
    expect(Number.isFinite(body.embeddingCoverage.published)).toBe(true);
  });

  it('stringifies a non-Error embedder probe failure in the degraded check', async () => {
    const services = healthyServices({
      embedder: {
        embed: async () => {
          // eslint-disable-next-line no-throw-literal
          throw 'ollama unreachable (string)';
        },
        identity: { id: 'nomic-embed@ollama-4', dim: 4 },
      },
    });
    const app = mount(services, scriptedPool().pool);
    const res = await app.request('/v1/admin/health', { headers: BEARER });
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      checks: { embedder: { status: string; message?: string; identity?: string } };
    };
    expect(body.checks.embedder.status).toBe('degraded');
    expect(body.checks.embedder.message).toContain('ollama unreachable');
    expect(body.checks.embedder.identity).toBe('nomic-embed@ollama-4');
  });
});
