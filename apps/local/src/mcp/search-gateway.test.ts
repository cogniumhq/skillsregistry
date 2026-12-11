// ══════════════════════════════════════════════════════════════════════════════
// McpSearchGateway — adapter binding the MCP search port to the local
// `ConfidenceGate`.
// ══════════════════════════════════════════════════════════════════════════════
//
// Thin delegation: the gateway threads the app-scoped `AfterResponse`
// captured at construction into `gate.findSkill(query, tenantId, options,
// afterResponse)` and returns the domain `FindSkillResponse` verbatim.
// Covers argument threading (including the captured AfterResponse), option
// passthrough, and verbatim response + error propagation.
// ══════════════════════════════════════════════════════════════════════════════

import { describe, expect, it, vi } from 'vitest';
import type { AfterResponse } from '@skillsregistry/domain/adapters';
import type {
  ConfidenceGate,
  FindSkillOptions,
} from '@skillsregistry/domain/intelligence';
import type { FindSkillResponse } from '@skillsregistry/domain/types';
import { McpSearchGateway } from './search-gateway.js';

function makeGate(
  findSkill: ConfidenceGate['findSkill'],
): ConfidenceGate {
  return { findSkill } as unknown as ConfidenceGate;
}

function makeAfterResponse(): AfterResponse {
  return { run: () => {} } as AfterResponse;
}

function makeResponse(overrides: Partial<FindSkillResponse> = {}): FindSkillResponse {
  return {
    results: [],
    confidence: 'high',
    enriched: false,
    meta: {
      matchSources: [],
      latencyMs: 1,
      tier: 1,
      cacheHit: false,
      llmInvoked: false,
    },
    ...overrides,
  } as unknown as FindSkillResponse;
}

describe('McpSearchGateway.findSkill', () => {
  it('threads query, tenantId, options and the construction-time AfterResponse', async () => {
    const response = makeResponse();
    const findSkill = vi.fn(async () => response);
    const gate = makeGate(findSkill);
    const afterResponse = makeAfterResponse();
    const gateway = new McpSearchGateway({ gate, afterResponse });

    const options: FindSkillOptions = { limit: 5, appetite: 'balanced' };
    const out = await gateway.findSkill('deploy fast', 'tenant-1', options);

    expect(out).toBe(response);
    expect(findSkill).toHaveBeenCalledTimes(1);
    expect(findSkill).toHaveBeenCalledWith(
      'deploy fast',
      'tenant-1',
      options,
      afterResponse,
    );
  });

  it('passes options through by reference (no copy, no projection)', async () => {
    const response = makeResponse();
    const findSkill = vi.fn(async () => response);
    const gate = makeGate(findSkill);
    const afterResponse = makeAfterResponse();
    const gateway = new McpSearchGateway({ gate, afterResponse });

    const options: FindSkillOptions = {
      limit: 3,
      appetite: 'exploratory',
      tags: ['ci'],
      categories: ['devops'],
      domains: ['payments'],
      minTrust: 0.7,
      allowVulnerable: false,
    };
    await gateway.findSkill('q', 't', options);

    expect(findSkill.mock.calls[0]?.[2]).toBe(options);
  });

  it('propagates gate rejections unchanged', async () => {
    const boom = new Error('provider down');
    const findSkill = vi.fn(async () => {
      throw boom;
    });
    const gate = makeGate(findSkill);
    const gateway = new McpSearchGateway({
      gate,
      afterResponse: makeAfterResponse(),
    });

    await expect(gateway.findSkill('q', 't', {})).rejects.toBe(boom);
  });
});
