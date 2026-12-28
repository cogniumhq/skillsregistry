// ══════════════════════════════════════════════════════════════════════════════
// TA-search-trust-floor-wire — MCP search_skills trust-floor wire contract
// ══════════════════════════════════════════════════════════════════════════════
//
// Hermetic L2: `searchSkillsTool.handler` over a stubbed SearchGatewayPort.
// Mirrors `search-skills.test.ts` doubles. The local-node gateway
// (`apps/local/src/mcp/search-gateway.ts`) already passes FindSkillOptions
// through by reference, and the domain gate honours minTrust /
// allowVulnerable overrides. The tool handler used to build FindSkillOptions
// WITHOUT those keys and forward `visibility` unchecked (#293). Appetite got
// the same validation treatment in #96.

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
  it('TA-4 forwards minTrust + allowVulnerable to findSkill (overriding appetite)', async () => {
    const { search, calls } = stubSearch();
    await searchSkillsTool.handler(
      { query: 'lint', appetite: 'balanced', minTrust: 0.9, allowVulnerable: false },
      makeCtx(search),
    );
    expect(calls[0]!.options).toMatchObject({ minTrust: 0.9, allowVulnerable: false });
  });

  it('TA-5 rejects visibility outside the 4-band enum with INVALID_PARAMS', async () => {
    const { search } = stubSearch();
    await expect(
      searchSkillsTool.handler({ query: 'lint', visibility: 'secret' }, makeCtx(search)),
    ).rejects.toMatchObject({ code: JSONRPC_INVALID_PARAMS });
    expect(search.findSkill).not.toHaveBeenCalled();
  });
});
