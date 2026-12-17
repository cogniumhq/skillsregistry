// ══════════════════════════════════════════════════════════════════════════════
// get_skill revoked read guard — MCP tool pin for TA-revoked-read-guard-4.
//
// Proves the tool half of the revoked read chain: when the lookup port
// reports `{ found: false }` (the `McpSkillLookup` mapping of a revoked
// local row — see `apps/local/src/mcp/revoked-read-guard.test.ts`), the
// `get_skill` handler returns the tool-level not-found envelope
// (`isError: true`, no `resolvedSkillId`) rather than a JSON-RPC error or a
// revoked payload. Hermetic: stubbed `SkillLookupPort`, no network.
// ══════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi } from 'vitest';
import { getSkillTool } from './get-skill.js';
import type {
  McpAdapters,
  ResolvedMcpConfig,
  SkillLookupPort,
  ToolContext,
} from '../types.js';

const CONFIG: ResolvedMcpConfig = {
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

function makeCtx(skills: SkillLookupPort, tenantId = 'tenant-1'): ToolContext {
  const adapters: Partial<McpAdapters> = { skills };
  return {
    adapters: adapters as McpAdapters,
    config: CONFIG,
    tenantId,
  };
}

describe('get_skill revoked read guard — TA-revoked-read-guard-4', () => {
  it('returns the tool-level not-found envelope for a revoked slug', async () => {
    const getSkillBySlug = vi.fn(async () => ({ found: false as const }));
    const skills: SkillLookupPort = { getSkillBySlug };
    const out = await getSkillTool.handler(
      { slug: 'evil-tool' },
      makeCtx(skills),
    );
    expect(getSkillBySlug).toHaveBeenCalledWith('evil-tool', 'tenant-1');
    expect(out.isError).toBe(true);
    expect(out.value).toEqual({ error: 'Skill not found', slug: 'evil-tool' });
    expect(out.resolvedSkillId).toBeUndefined();
  });
});
