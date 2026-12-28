// ══════════════════════════════════════════════════════════════════════════════
// search_skills — natural-language skill discovery
// ══════════════════════════════════════════════════════════════════════════════

import type {
  Appetite,
  FindSkillOptions,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../types.js';
import { JSONRPC_INVALID_PARAMS, McpError } from '../errors.js';
import { APPETITES, SKILL_VISIBILITIES } from '@skillsregistry/domain/types';
import {
  asRecord,
  clampLimit,
  optBool,
  optNumberInRange,
  optString,
  optStringArray,
  reqString,
} from '../args.js';

async function handler(args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const rec = asRecord(args);
  const query = reqString(rec, 'query');

  if (query.length > ctx.config.searchQueryMax) {
    throw new McpError(
      JSONRPC_INVALID_PARAMS,
      `query exceeds maximum length of ${ctx.config.searchQueryMax} characters`,
    );
  }

  const limit = clampLimit(rec, ctx.config.searchDefaultLimit, ctx.config.searchMaxLimit);

  const runtimeEnv = optString(rec, 'runtimeEnv');

  // #96: the appetite vocabulary is the domain's (strict|cautious|balanced|
  // adventurous). Anything else used to be forwarded verbatim and fell
  // through `appetiteToTrustThreshold`'s exhaustive switch — no trust floor.
  const appetiteRaw = optString(rec, 'appetite');
  if (appetiteRaw !== undefined && !(APPETITES as readonly string[]).includes(appetiteRaw)) {
    throw new McpError(
      JSONRPC_INVALID_PARAMS,
      `Unknown appetite: '${appetiteRaw}'. Expected one of: ${APPETITES.join(', ')}.`,
    );
  }

  // #293: same treatment for visibility — an unknown band is an error, not a
  // value to hand to the provider.
  const visibilityRaw = optString(rec, 'visibility');
  if (
    visibilityRaw !== undefined &&
    !(SKILL_VISIBILITIES as readonly string[]).includes(visibilityRaw)
  ) {
    throw new McpError(
      JSONRPC_INVALID_PARAMS,
      `Unknown visibility: '${visibilityRaw}'. Expected one of: ${SKILL_VISIBILITIES.join(', ')}.`,
    );
  }

  const findOptions: FindSkillOptions = {
    limit,
    appetite: appetiteRaw as Appetite | undefined,
    minTrust: optNumberInRange(rec, 'minTrust', 0, 1),
    allowVulnerable: optBool(rec, 'allowVulnerable'),
    tags: optStringArray(rec, 'tags'),
    category: optString(rec, 'category'),
    runtimeEnv: runtimeEnv ? [runtimeEnv] : undefined,
    visibility: visibilityRaw as FindSkillOptions['visibility'],
    portable: optBool(rec, 'portable'),
  };

  const value = await ctx.adapters.search.findSkill(query, ctx.tenantId, findOptions);
  // Search is discovery — don't roll into agent_invocation_count.
  return { value };
}

export const searchSkillsTool: ToolDefinition = {
  name: 'search_skills',
  description:
    'Search the registry for skills matching a natural-language query. Returns confidence-tiered results (T1/T2/T3) with trust signals.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Natural-language search query.' },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 50,
        description: 'Maximum results to return. Defaults to env MCP_SEARCH_DEFAULT_LIMIT.',
      },
      appetite: {
        type: 'string',
        enum: [...APPETITES],
        description:
          'Risk appetite — trust-score floor applied to results: "strict" (≥0.85) | "cautious" (≥0.7) | "balanced" (≥0.5, default) | "adventurous" (≥0.2).',
      },
      minTrust: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        description: 'Hard trust-score floor (0..1). Overrides the appetite floor when set.',
      },
      allowVulnerable: {
        type: 'boolean',
        description:
          'Whether to include skills with status vulnerable or contains-vulnerable. Overrides the appetite default when set (strict, cautious: false; balanced, adventurous: true).',
      },
      tags: { type: 'array', items: { type: 'string' } },
      category: { type: 'string' },
      runtimeEnv: {
        type: 'string',
        description: 'Runtime: "api" | "vm" | "llm" | "agent".',
      },
      visibility: { type: 'string', enum: [...SKILL_VISIBILITIES] },
      portable: { type: 'boolean' },
    },
    required: ['query'],
  },
  handler,
};
