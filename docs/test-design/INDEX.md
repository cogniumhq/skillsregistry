# Test design index

| Date | Flow | Layer | Total cases | Automated |
|------|------|-------|-------------|-----------|
| 2026-11-24 | [upstream-error-http-map](./upstream-error-http-map.md) | L2 hermetic | 5 | 5 |
| 2026-12-02 | [revocation-delta-apply](./revocation-delta-apply.md) | L2 hermetic E2E + L3 blueprint | 6 | 5 @ `apps/local/src/upstream-client/revocation-delta-hermetic.test.ts` |
| 2026-12-13 | [revoked-read-guard](./revoked-read-guard.md) ([ARCHITECTURE](./ARCHITECTURE.md)) | L2 hermetic read/MCP E2E + L3 blueprint | 5 | 4 @ `apps/local/src/skills/revoked-read-guard.test.ts` + `apps/local/src/mcp/revoked-read-guard.test.ts` + `packages/mcp/src/tools/get-skill-revoked.test.ts` (guard landed in #284, TA-1 is a plain test; TA-5 needs-runner-wiring) |
