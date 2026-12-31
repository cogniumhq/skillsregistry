---
"@skillsregistry/domain": patch
---

`normalizeRepositoryUrl` drops `?` and `#` suffixes on `github.com` and `gitlab.com` links so npm `#readme` homepages and GitHub tab URLs dedupe with the clone URL (#299). Other hosts keep query strings when they name the repository.