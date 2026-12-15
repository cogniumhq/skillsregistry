// ══════════════════════════════════════════════════════════════════════════════
// revoked-read-guard — MCP lookup pin for TA-revoked-read-guard-4 (local half).
//
// `McpSkillLookup.getSkillBySlug` delegates to `SkillsClient.getSkill`, so a
// revoked row that `getSkill` reports as `UpstreamError('not_found')` must
// surface to MCP callers as `{ found: false }` — which the `get_skill` tool
// renders as the tool-level `{ error: 'Skill not found' }` envelope with
// `isError: true` (real MCP E2E half lives in
// `packages/mcp/src/tools/get-skill-revoked.test.ts`). Hermetic: stubbed
// `SkillsClient`, no Postgres, no network.
// ══════════════════════════════════════════════════════════════════════════════

import { describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../upstream-client/errors.js';
import type { SkillsClient } from '../skills/index.js';
import { McpSkillLookup } from './skill-lookup.js';

describe('McpSkillLookup revoked read guard — TA-revoked-read-guard-4', () => {
  it('maps a revoked-row not_found to found:false for MCP callers', async () => {
    const getSkill = vi.fn(async () => {
      throw new UpstreamError(
        'not_found',
        "local skill 'evil-tool' is revoked",
      );
    });
    const skillsClient = { getSkill } as unknown as SkillsClient;
    const lookup = new McpSkillLookup({ skillsClient });

    await expect(
      lookup.getSkillBySlug('evil-tool', 'tenant-1'),
    ).resolves.toEqual({ found: false });
    expect(getSkill).toHaveBeenCalledWith('evil-tool');
  });
});
