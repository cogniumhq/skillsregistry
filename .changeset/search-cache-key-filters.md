---
"@skillsregistry/domain": patch
---

`ConfidenceGate` no longer answers from the entry of a request with another limit or other filters (#296). `limit` (when it is not the default 10), `tags`, `category`, `categories`, `domains`, `runtimeEnv`, `visibility` and `portable` now go into the `appetite` argument it gives `SearchCachePort`, next to the trust-floor overrides. Many or long options go in as a SHA-256, so the argument stays under 120 characters. A request with only defaults keeps its key, so entries an earlier version wrote for a filtered request can still answer it until they expire: change the key prefix or clear the cache on upgrade (the local node does). The port interface is unchanged.
