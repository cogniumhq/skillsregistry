// ══════════════════════════════════════════════════════════════════════════════
// McpSkillLookup — adapter binding the MCP skill-lookup port to the local
// `SkillsClient`.
// ══════════════════════════════════════════════════════════════════════════════
//
// Covers: hit → `{ found: true }` with the `SkillDetail` payload, air-gap /
// local miss collapsed from `UpstreamError('not_found')` into
// `{ found: false }`, and passthrough of every other error (non-not_found
// UpstreamError + non-UpstreamError).
//
// ══════════════════════════════════════════════════════════════════════════════

import { describe, expect, it, vi } from 'vitest';
import type { SkillDetail } from '@skillsregistry/mcp';
import { UpstreamError } from '../upstream-client/errors.js';
import type { SkillsClient } from '../skills/index.js';
import { McpSkillLookup } from './skill-lookup.js';

function makeDetail(overrides: Partial<SkillDetail> = {}): SkillDetail {
  return {
    id: 'skill-1',
    name: 'Demo',
    slug: 'demo',
    version: '1.0.0',
    description: null,
    agentSummary: null,
    trustScore: 0.9,
    verificationTier: 'verified',
    trustBadge: null,
    status: 'published',
    executionLayer: null,
    mcpUrl: null,
    skillMd: null,
    capabilitiesRequired: [],
    skillType: 'atomic',
    schemaJson: null,
    source: 'local',
    sourceUrl: null,
    tags: [],
    category: null,
    categories: [],
    ecosystem: null,
    language: null,
    license: null,
    readme: null,
    r2BundleKey: null,
    authRequirements: null,
    installMethod: null,
    forkedFrom: null,
    runCount: 0,
    lastRunAt: null,
    authorId: null,
    authorType: 'human',
    tenantId: null,
    revokedReason: null,
    remediationMessage: null,
    remediationUrl: null,
    replacementSkillId: null,
    replacementSlug: null,
    shareUrl: 'https://example.test/skills/demo',
    avgExecutionTimeMs: null,
    errorRate: null,
    humanStarCount: 0,
    humanForkCount: 0,
    agentInvocationCount: 0,
    runtimeEnv: 'node',
    visibility: 'public',
    environmentVariables: [],
    cogniumScanned: false,
    cogniumScannedAt: null,
    scanCoverage: null,
    contentSafetyPassed: null,
    qualityScore: null,
    qualityTier: null,
    qualityResults: null,
    qualityAnalyzedAt: null,
    trustScoreV2: null,
    trustTier: null,
    trustResults: null,
    trustAnalyzedAt: null,
    understandResults: null,
    understandAnalyzedAt: null,
    specAlignmentScore: null,
    specGaps: null,
    specAnalyzedAt: null,
    publisherKeyId: null,
    signatureVerifiedAt: null,
    signatureFailureReason: null,
    createdAt: null,
    updatedAt: null,
    publishedAt: null,
    ...overrides,
  };
}

describe('McpSkillLookup.getSkillBySlug', () => {
  it('returns found:true with the SkillDetail payload on a hit', async () => {
    const detail = makeDetail({ slug: 'demo' });
    const getSkill = vi.fn(async () => ({
      source: 'local',
      skill: detail,
    }));
    const skillsClient = { getSkill } as unknown as SkillsClient;
    const lookup = new McpSkillLookup({ skillsClient });

    const out = await lookup.getSkillBySlug('demo', 'tenant-1');

    expect(out).toEqual({ found: true, data: detail });
    expect(getSkill).toHaveBeenCalledWith('demo');
  });

  it('maps UpstreamError not_found to found:false (air-gap / local miss)', async () => {
    const getSkill = vi.fn(async () => {
      throw new UpstreamError(
        'not_found',
        'no local skill with id demo (air-gap mode)',
      );
    });
    const skillsClient = { getSkill } as unknown as SkillsClient;
    const lookup = new McpSkillLookup({ skillsClient });

    await expect(lookup.getSkillBySlug('demo', 'tenant-1')).resolves.toEqual({
      found: false,
    });
  });

  it('rethrows non-not_found UpstreamErrors', async () => {
    for (const code of [
      'upstream_not_configured',
      'bad_request',
      'rate_limited',
    ] as const) {
      const getSkill = vi.fn(async () => {
        throw new UpstreamError(code, 'upstream failure');
      });
      const skillsClient = { getSkill } as unknown as SkillsClient;
      const lookup = new McpSkillLookup({ skillsClient });
      await expect(
        lookup.getSkillBySlug('demo', 'tenant-1'),
      ).rejects.toMatchObject({ code });
    }
  });

  it('rethrows non-UpstreamError failures unchanged', async () => {
    const boom = new Error('db down');
    const getSkill = vi.fn(async () => {
      throw boom;
    });
    const skillsClient = { getSkill } as unknown as SkillsClient;
    const lookup = new McpSkillLookup({ skillsClient });

    await expect(lookup.getSkillBySlug('demo', 'tenant-1')).rejects.toBe(boom);
  });
});
