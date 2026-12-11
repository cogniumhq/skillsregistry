// ══════════════════════════════════════════════════════════════════════════════
// McpCompositionLookup — no-op composition lookup for the local MVP.
// ══════════════════════════════════════════════════════════════════════════════
//
// The local node does not index compositions yet, so the lookup always
// returns `{ found: false }` regardless of slug or tenant. Covers the
// constant-false contract across representative inputs.
// ══════════════════════════════════════════════════════════════════════════════

import { describe, expect, it } from 'vitest';
import { McpCompositionLookup } from './composition-lookup.js';

describe('McpCompositionLookup.getCompositionBySlug', () => {
  it('always returns found:false', async () => {
    const lookup = new McpCompositionLookup();
    for (const [slug, tenantId] of [
      ['deploy-pipeline', 'tenant-1'],
      ['', ''],
      ['a-very-long-slug-' + 'x'.repeat(200), 'tenant-2'],
    ] as Array<[string, string]>) {
      await expect(
        lookup.getCompositionBySlug(slug, tenantId),
      ).resolves.toEqual({ found: false });
    }
  });
});
