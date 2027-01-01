# SpecTrace report copy equivalence

`evaluateSpecTraceCiWithArtifacts` compares normalized JUnit report copies for
the same artifact ID by canonical content rather than raw `JSON.stringify`
output.

- Plain object keys are sorted lexicographically at every level (top-level,
  `tool`, `summary`, and each test case), so independently deserialized copies
  with reordered property insertion order are accepted as equivalent.
- Array order is preserved because trusted case links refer to report-local
  `testIndex` positions. Swapped equal-name tests or an extra test case are
  rejected as conflicting copies before assessment.
- Canonicalization is bounded (maximum depth 8, maximum 64 keys per object,
  maximum `JUNIT_MAX_TEST_CASES` array entries) and rejects non-finite numbers,
  non-plain objects, undefined values, and cycles.
- Every inventory entry is validated against the supplied `tenantId`,
  `installationId`, `repositoryId`, and `headSha` even when no report copy
  arrives for that entry.

Report transport, correlation authority, the public interface, and the wording
for empty (`No CI evidence available.`) and incomplete
(`CI evidence snapshot is incomplete.`) snapshots remain unchanged.
