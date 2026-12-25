---
"@skillsregistry/domain": minor
---

Add `isTextNormSha256(value)`, a type guard that is true only for the 64-char lowercase hex shape `textNormSha256()` produces. Use it before comparing a stored or received fingerprint.
