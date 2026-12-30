# Dependency review delta input

`normalizeDependencyReviewDelta` is a pure internal normalizer for dependency changes that a caller has already decoded and verified. The caller supplies the trusted repository, base commit and head commit. The envelope and every change must match that binding, so stale heads and mixed revisions are rejected before a normalized result is returned.

The normalized record retains package name, ecosystem, manifest path, added or removed action, version and source attribution. A package may appear in several manifests, and an upgrade is represented by its removed old version and added new version. Exact duplicate records collapse; conflicting records with the same ecosystem, package, manifest and action fail. Paths must be relative and cannot contain empty, `.` or `..` segments. Record counts and each string field have fixed bounds.

`complete` is carried explicitly. A complete empty change list means the verified comparison found no changes; an incomplete empty list means evidence is missing or partial. The normalizer does not establish whether the caller's completeness claim is true.

This is an internal dependency review input alongside the scanner and SBOM bundle. It does not parse a GitHub wire format, call GitHub, look up advisories, analyze vulnerabilities, or establish that a scanner ran. The caller remains responsible for authenticating the repository, verifying the decoded evidence and its completeness, and obtaining current trusted base and head revisions.
