// ══════════════════════════════════════════════════════════════════════════════
// TA-search-trust-floor-wire — MCP search_skills trust-floor wire contract
// ══════════════════════════════════════════════════════════════════════════════
//
// Hermetic L2: `searchSkillsTool.handler` over a stubbed SearchGatewayPort.
// Mirrors `search-skills.test.ts` doubles. The local-node gateway
// (`apps/local/src/mcp/search-gateway.ts`) already passes FindSkillOptions
// through by reference, and the domain gate honours minTrust /
// allowVulnerable overrides — but the tool handler builds FindSkillOptions
// WITHOUT those keys and forwards `visibility` unchecked (a bare cast).
// Appetite got the same validation treatment in #96 because an unknown
// value forwarded verbatim fell through the exhaustive switch and lost
// the trust floor; visibility is the remaining enum with that shape, and
// minTrust is the remaining numeric trust floor the handler drops.
// `it.fails` cases assert the contract and fail today (defect #293; flip to
// plain `it` when fixed — see revoked-read-guard precedent).

import { describe, expect, it, vi } from 'vitest';
import { searchSkillsTool } from './search-skills.js';
import { JSONRPC_INVALID_PARAMS } from '../errors.js';
import type {
  McpAdapters, ResolvedMcpConfig, SearchGatewayPort, ToolContext,
} from '../types.js';

interface FindCall { query: string; tenantId: string; options: unknown }

function stubSearch(response: unknown = { results: [] }) {
  const calls: FindCall[] = [];
  const search: SearchGatewayPort = {
    findSkill: vi.fn(async (query: string, tenantId: string, options: unknown) => {
      calls.push({ query, tenantId, options });
      return response as never;
    }),
  };
  return { search, calls };
}

function baseConfig(): ResolvedMcpConfig {
  return {
    serverName: 'sr', serverVersion: '1.0.0', canonicalOrigin: undefined,
    documentationUrl: undefined, openapiUrl: undefined,
    searchDefaultLimit: 10, searchMaxLimit: 50, searchQueryMax: 500,
    leaderboardDefaultLimit: 20, leaderboardMaxLimit: 100, batchMax: 20,
  };
}

function makeCtx(search: SearchGatewayPort): ToolContext {
  const adapters: Partial<McpAdapters> = { search };
  return { adapters: adapters as McpAdapters, config: baseConfig(), tenantId: 'tenant_a' };
}

describe('TA-search-trust-floor-wire — MCP search_skills', () => {
  it.fails('TA-4 forwards minTrust + allowVulnerable to findSkill (overriding appetite)', async () => {
    const { search, calls } = stubSearch();
    await searchSkillsTool.handler(
      { query: 'lint', appetite: 'balanced', minTrust: 0.9, allowVulnerable: false },
      makeCtx(search),
    );
    expect(calls[0]!.options).toMatchObject({ minTrust: 0.9, allowVulnerable: false });
  });

  it.fails('TA-5 rejects visibility outside the 4-band enum with INVALID_PARAMS', async () => {
    const { search } = stubSearch();
    await expect(
      searchSkillsTool.handler({ query: 'lint', visibility: 'secret' }, makeCtx(search)),
    ).rejects.toMatchObject({ code: JSONRPC_INVALID_PARAMS });
    expect(search.findSkill).not.toHaveBeenCalled();
  });
});
