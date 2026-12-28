---
"@skillsregistry/domain": minor
"@skillsregistry/mcp": minor
---

Search trust floor reaches the gate (#293).

- `search_skills` accepts `minTrust` (0..1) and `allowVulnerable`, declares both in its input schema and forwards them; they used to be dropped, so the appetite default applied. Out-of-range or wrongly typed values are rejected with JSON-RPC invalid-params (-32602).
- `search_skills` rejects an unknown `visibility` with invalid-params instead of passing it to the provider, and advertises the allowed values as an `enum`.
- `ConfidenceGate` includes explicit `minTrust` / `allowVulnerable` values in the `appetite` argument it gives `SearchCachePort`, so a request with its own floor is never answered from an entry cached under another one. Requests without them keep the same key. The port interface is unchanged.
- `CompositionDetector.detect()` applies the same two overrides to its part searches when they are set.
- New export `SKILL_VISIBILITIES`, the runtime list of `SkillVisibility`.
