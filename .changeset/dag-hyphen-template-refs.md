---
"@skillsregistry/dag": patch
---

DAG template patterns now treat hyphens as part of step ids and field names in conditions and input-map validation. Graphs that relied on the old bug (hyphenated references skipped) will now fail validation or evaluate conditions correctly.