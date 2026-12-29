import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const REQUIRED_MIN: Record<string, string> = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/local',
  ADMIN_TOKEN: 'secret-token-value',
};

function catchConfigError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return err as ConfigError;
  }
  throw new Error('expected ConfigError');
}

describe('loadConfig — budget cron and TTL', () => {
  it('rejects an invalid BUDGET_REFRESH_CRON with a named issue', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, BUDGET_REFRESH_CRON: 'not-a-cron' }),
    );
    expect(err.issues.some((i) => i.startsWith('BUDGET_REFRESH_CRON'))).toBe(true);
    expect(err.issues.join('\n')).toMatch(/must be a valid cron expression/);
  });

  it('accepts a valid BUDGET_REFRESH_CRON and BUDGET_TTL_SECONDS', () => {
    const cfg = loadConfig({
      ...REQUIRED_MIN,
      BUDGET_REFRESH_CRON: '*/15 * * * *',
      BUDGET_TTL_SECONDS: '7200',
    });
    expect(cfg.budget.refreshCron).toBe('*/15 * * * *');
    expect(cfg.budget.ttlSeconds).toBe(7200);
  });

  it('rejects BUDGET_TTL_SECONDS below the 60s minimum', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, BUDGET_TTL_SECONDS: '30' }),
    );
    expect(err.issues.some((i) => i.startsWith('BUDGET_TTL_SECONDS'))).toBe(true);
  });
});

describe('loadConfig — artifact base dir', () => {
  it('rejects a relative ARTIFACT_BASE_DIR and reports the issue', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, ARTIFACT_BASE_DIR: 'relative/artifacts' }),
    );
    expect(err.issues.some((i) => i.startsWith('ARTIFACT_BASE_DIR'))).toBe(true);
    expect(err.issues.join('\n')).toMatch(/must be an absolute path/);
  });

  it('accepts an absolute ARTIFACT_BASE_DIR verbatim', () => {
    const cfg = loadConfig({ ...REQUIRED_MIN, ARTIFACT_BASE_DIR: '/var/lib/skillsregistry/artifacts' });
    expect(cfg.artifact.baseDir).toBe('/var/lib/skillsregistry/artifacts');
  });

  it('trims surrounding whitespace on ARTIFACT_BASE_DIR', () => {
    const cfg = loadConfig({ ...REQUIRED_MIN, ARTIFACT_BASE_DIR: '  /tmp/artifacts  ' });
    expect(cfg.artifact.baseDir).toBe('/tmp/artifacts');
  });

  it('falls back to <cwd>/data/artifacts when unset or blank', () => {
    const expected = join(process.cwd(), 'data', 'artifacts');
    expect(loadConfig(REQUIRED_MIN).artifact.baseDir).toBe(expected);
    expect(
      loadConfig({ ...REQUIRED_MIN, ARTIFACT_BASE_DIR: '   ' }).artifact.baseDir,
    ).toBe(expected);
  });
});

describe('loadConfig — search thresholds (parseFloatMin)', () => {
  it('accepts in-range SEARCH_TIER1_THRESHOLD and SEARCH_TIER2_THRESHOLD', () => {
    const cfg = loadConfig({
      ...REQUIRED_MIN,
      SEARCH_TIER1_THRESHOLD: '0.7',
      SEARCH_TIER2_THRESHOLD: '0.55',
    });
    expect(cfg.search.tier1Threshold).toBeCloseTo(0.7);
    expect(cfg.search.tier2Threshold).toBeCloseTo(0.55);
  });

  it('rejects a tier-1 threshold above 1', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, SEARCH_TIER1_THRESHOLD: '1.5' }),
    );
    expect(err.issues.some((i) => i.startsWith('SEARCH_TIER1_THRESHOLD'))).toBe(true);
    expect(err.issues.join('\n')).toMatch(/must be a number between 0 and 1/);
  });

  it('rejects a tier-2 threshold below 0', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, SEARCH_TIER2_THRESHOLD: '-0.1' }),
    );
    expect(err.issues.some((i) => i.startsWith('SEARCH_TIER2_THRESHOLD'))).toBe(true);
  });

  it('rejects a non-numeric tier threshold', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, SEARCH_TIER1_THRESHOLD: 'high' }),
    );
    expect(err.issues.some((i) => i.startsWith('SEARCH_TIER1_THRESHOLD'))).toBe(true);
  });

  it('rejects a non-finite tier threshold (Infinity)', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, SEARCH_TIER2_THRESHOLD: 'Infinity' }),
    );
    expect(err.issues.some((i) => i.startsWith('SEARCH_TIER2_THRESHOLD'))).toBe(true);
  });

  it('leaves tier thresholds undefined when blank', () => {
    const cfg = loadConfig({
      ...REQUIRED_MIN,
      SEARCH_TIER1_THRESHOLD: '',
      SEARCH_TIER2_THRESHOLD: '   ',
    });
    expect(cfg.search.tier1Threshold).toBeUndefined();
    expect(cfg.search.tier2Threshold).toBeUndefined();
  });

  it('accepts the boundary values 0 and 1', () => {
    const cfg = loadConfig({
      ...REQUIRED_MIN,
      SEARCH_TIER1_THRESHOLD: '1',
      SEARCH_TIER2_THRESHOLD: '0',
    });
    expect(cfg.search.tier1Threshold).toBe(1);
    expect(cfg.search.tier2Threshold).toBe(0);
  });
});

describe('loadConfig — search fusion mode and appetite', () => {
  it('rejects an unknown SEARCH_FUSION_MODE and names it', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, SEARCH_FUSION_MODE: 'bm25' }),
    );
    expect(err.issues.some((i) => i.startsWith('SEARCH_FUSION_MODE'))).toBe(true);
    expect(err.issues.join('\n')).toMatch(/must be linear\|rrf/);
  });

  it('accepts SEARCH_FUSION_MODE=rrf', () => {
    const cfg = loadConfig({ ...REQUIRED_MIN, SEARCH_FUSION_MODE: 'rrf' });
    expect(cfg.search.fusionMode).toBe('rrf');
  });

  it('accepts each valid SEARCH_DEFAULT_APPETITE', () => {
    for (const appetite of ['strict', 'cautious', 'balanced', 'adventurous'] as const) {
      const cfg = loadConfig({ ...REQUIRED_MIN, SEARCH_DEFAULT_APPETITE: appetite });
      expect(cfg.search.defaultAppetite).toBe(appetite);
    }
  });

  it('rejects an unknown SEARCH_DEFAULT_APPETITE', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, SEARCH_DEFAULT_APPETITE: 'reckless' }),
    );
    expect(err.issues.some((i) => i.startsWith('SEARCH_DEFAULT_APPETITE'))).toBe(true);
    expect(err.issues.join('\n')).toMatch(/must be strict\|cautious\|balanced\|adventurous/);
  });
});

describe('loadConfig — MCP optional URLs', () => {
  it('leaves canonicalOrigin/documentationUrl/openapiUrl undefined when blank', () => {
    const cfg = loadConfig({
      ...REQUIRED_MIN,
      MCP_CANONICAL_ORIGIN: '',
      MCP_DOCUMENTATION_URL: '   ',
    });
    expect(cfg.mcp.canonicalOrigin).toBeUndefined();
    expect(cfg.mcp.documentationUrl).toBeUndefined();
    expect(cfg.mcp.openapiUrl).toBeUndefined();
  });

  it('trims and keeps set MCP optional URLs', () => {
    const cfg = loadConfig({
      ...REQUIRED_MIN,
      MCP_CANONICAL_ORIGIN: '  https://mcp.example.com  ',
      MCP_DOCUMENTATION_URL: 'https://example.com/docs',
      MCP_OPENAPI_URL: 'https://example.com/openapi.json',
    });
    expect(cfg.mcp.canonicalOrigin).toBe('https://mcp.example.com');
    expect(cfg.mcp.documentationUrl).toBe('https://example.com/docs');
    expect(cfg.mcp.openapiUrl).toBe('https://example.com/openapi.json');
  });
});

describe('loadConfig — upstream partial and fallback branches', () => {
  it('requires MOTHERSHIP_URL when only the API key is set', () => {
    const err = catchConfigError(() =>
      loadConfig({ ...REQUIRED_MIN, MOTHERSHIP_API_KEY: 'sk_test_123' }),
    );
    expect(err.issues.some((i) => i.startsWith('MOTHERSHIP_URL'))).toBe(true);
    expect(err.issues.some((i) => i.startsWith('TENANT_ID'))).toBe(true);
  });

  it('requires TENANT_ID when URL and API key are set', () => {
    const err = catchConfigError(() =>
      loadConfig({
        ...REQUIRED_MIN,
        MOTHERSHIP_URL: 'https://api.example.com',
        MOTHERSHIP_API_KEY: 'sk_test_123',
      }),
    );
    expect(err.issues).toHaveLength(1);
    expect(err.issues[0]).toMatch(/^TENANT_ID:/);
  });

  it('defaults UPSTREAM_SEARCH_FALLBACK to true when blank', () => {
    const cfg = loadConfig({
      ...REQUIRED_MIN,
      MOTHERSHIP_URL: 'https://api.example.com',
      MOTHERSHIP_API_KEY: 'k',
      TENANT_ID: 't',
      UPSTREAM_SEARCH_FALLBACK: '  ',
    });
    expect(cfg.upstream?.searchFallback).toBe(true);
  });
});
