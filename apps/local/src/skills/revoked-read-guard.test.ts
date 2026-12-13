// ══════════════════════════════════════════════════════════════════════════════
// revoked-read-guard — L2 hermetic E2E pins for the revoked read guard.
//
// Search already excludes `status='revoked'` rows (`BLOCKED_STATUSES` in
// `packages/domain/src/providers/pgvector-provider.ts`), but the read path
// did not: `SkillsClient.getSkill` returns any `loadLocal` row 200, so a
// revoked row stays servable on `GET /v1/skills/:id` — and through it on
// the MCP `get_skill` tool — until the future poll/apply step flips the
// row. These pins define the read-side contract the guard must hold:
//
//   - TA-revoked-read-guard-1: a revoked local row reads as `not_found`
//     (never served 200); upstream is never consulted for it.
//   - TA-revoked-read-guard-2: the revoked envelope keeps forensics —
//     `formatSkillDetail` passes reason/remediation/replacement through.
//   - TA-revoked-read-guard-3: `deprecated` soft state stays servable.
//
// Hermetic: programmable fake `Pool` answers the single `loadLocal`
// SELECT; no Postgres, no network.
// ══════════════════════════════════════════════════════════════════════════════

import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../upstream-client/errors.js';
import type { UpstreamClient } from '../upstream-client/index.js';
import { SkillsClient, formatSkillDetail } from './skills-client.js';

function makeUpstream(overrides: Partial<UpstreamClient> = {}): UpstreamClient {
  return {
    getSkill: async () => {
      throw new UpstreamError(
        'upstream_not_configured',
        'air-gap',
      );
    },
    ...overrides,
  } as unknown as UpstreamClient;
}

/** Pool answering exactly one `loadLocal` SELECT with the given row. */
function makePoolWithRow(row: Record<string, unknown>): {
  pool: Pool;
  queries: string[];
} {
  const queries: string[] = [];
  const pool = {
    query: async (sql: string) => {
      queries.push(sql);
      return { rowCount: 1, rows: [row] };
    },
  } as unknown as Pool;
  return { pool, queries };
}

const SILENT_LOGGER = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function revokedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'uuid-revoked',
    name: 'evil-tool',
    slug: 'evil-tool',
    version: '1.0.0',
    source: 'upstream',
    description: 'revoked upstream',
    agent_summary: null,
    trust_score: null,
    verification_tier: null,
    trust_badge: null,
    status: 'revoked',
    execution_layer: 'api',
    mcp_url: null,
    skill_md: null,
    capabilities_required: null,
    skill_type: 'atomic',
    schema_json: null,
    source_url: null,
    tags: null,
    category: null,
    categories: null,
    ecosystem: null,
    language: null,
    license: null,
    readme: null,
    r2_bundle_key: null,
    auth_requirements: null,
    install_method: null,
    forked_from: null,
    run_count: 0,
    last_run_at: null,
    author_id: null,
    author_type: 'human',
    tenant_id: null,
    revoked_reason: 'security',
    remediation_message: 'Uninstall immediately; rotate exposed keys.',
    remediation_url: 'https://example.test/remediation/evil-tool',
    replacement_skill_id: 'uuid-replacement',
    avg_execution_time_ms: null,
    error_rate: null,
    human_star_count: 0,
    human_fork_count: 0,
    agent_invocation_count: 0,
    runtime_env: 'api',
    visibility: 'public',
    environment_variables: null,
    cognium_scanned_at: null,
    scan_coverage: null,
    content_safety_passed: null,
    quality_score: null,
    quality_tier: null,
    quality_results: null,
    quality_analyzed_at: null,
    trust_score_v2: null,
    trust_tier: null,
    trust_results: null,
    trust_analyzed_at: null,
    understand_results: null,
    understand_analyzed_at: null,
    spec_alignment_score: null,
    spec_gaps: null,
    spec_analyzed_at: null,
    publisher_key_id: null,
    signature_verified_at: null,
    signature_failure_reason: null,
    created_at: null,
    updated_at: null,
    published_at: null,
    mothership_skill_id: 'ms-evil',
    mothership_url: null,
    sandbox: null,
    ...overrides,
  };
}

describe('revoked read guard — TA-revoked-read-guard-1', () => {
  // Known failure pinned to cogniumhq/skillsregistry#276: `getSkill` serves
  // the revoked row 200 instead of throwing `not_found`. `it.fails` ratchets
  // the guard — it turns green (and fails the run) the moment the guard
  // lands, so the pin is removed then, not weakened.
  it.fails('reads a revoked local row as not_found and never touches upstream', async () => {
    const { pool } = makePoolWithRow(revokedRow());
    const upstreamGetSkill = vi.fn();
    const upstream = makeUpstream({ getSkill: upstreamGetSkill });
    const client = new SkillsClient({ upstream, pool, logger: SILENT_LOGGER });

    await expect(client.getSkill('evil-tool')).rejects.toMatchObject({
      name: 'UpstreamError',
      code: 'not_found',
    });
    await expect(client.getSkill('evil-tool')).rejects.toThrow(
      /evil-tool/,
    );
    expect(upstreamGetSkill).not.toHaveBeenCalled();
  });
});

describe('revoked read guard — TA-revoked-read-guard-2', () => {
  it('keeps revocation forensics on the formatted envelope', () => {
    const detail = formatSkillDetail(
      revokedRow() as unknown as Parameters<typeof formatSkillDetail>[0],
    ) as Record<string, unknown>;
    expect(detail.status).toBe('revoked');
    expect(detail.revokedReason).toBe('security');
    expect(detail.remediationMessage).toBe(
      'Uninstall immediately; rotate exposed keys.',
    );
    expect(detail.remediationUrl).toBe(
      'https://example.test/remediation/evil-tool',
    );
    expect(detail.replacementSkillId).toBe('uuid-replacement');
  });
});

describe('revoked read guard — TA-revoked-read-guard-3', () => {
  it('keeps deprecated soft state servable (only hard revoked is guarded)', async () => {
    const { pool } = makePoolWithRow(
      revokedRow({ status: 'deprecated', revoked_reason: null }),
    );
    const upstreamGetSkill = vi.fn();
    const upstream = makeUpstream({ getSkill: upstreamGetSkill });
    const client = new SkillsClient({ upstream, pool, logger: SILENT_LOGGER });

    const result = await client.getSkill('soft-tool');
    expect(result.source).toBe('local');
    expect(
      (result.skill as Record<string, unknown>).status,
    ).toBe('deprecated');
    expect(upstreamGetSkill).not.toHaveBeenCalled();
  });
});
