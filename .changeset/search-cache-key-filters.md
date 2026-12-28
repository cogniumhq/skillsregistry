---
"@skillsregistry/domain": patch
---

`ConfidenceGate` no longer answers from the entry of a request with another limit or other filters (#296). `limit` (when it is not the default 10), `tags`, `category`, `categories`, `domains`, `runtimeEnv`, `visibility` and `portable` now go into the `appetite` argument it gives `SearchCachePort`, next to the trust-floor overrides. A request with only defaults keeps its key, and the port interface is unchanged.
