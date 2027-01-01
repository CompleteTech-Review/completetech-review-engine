# Discipline latency index

`disciplineFirstReview` builds in-memory lookup indexes after validating the full
evidence set once via `reviewLatencyByPullRequest`:

- **Assignments by case and discipline**: `memberships` rejects duplicate
  `(caseId, discipline)` pairs while `caseIdsByDiscipline` groups assigned case IDs
  by discipline in a single pass ($O(A)$ for $A$ assignments).
- **Completed runs by case**: `completed` records each completed `runId` once (so
  identical receipt replays remain idempotent) and `completedRunsByCase` maps each
  completed `caseId` to the distinct completed runs that contain it ($O(R)$ for $R$
  receipt case results).
- **Validated mappings by run and case**: `mappingsByRunAndCase` is keyed by
  `[evaluationRunId, caseId]` and verifies that each mapping references a completed
  run and case with no duplicates ($O(M)$ for $M$ mappings). `mappingsByCase` groups
  mappings by `caseId` for subset selection.
- **Admissions and publications**: `admissionsByCase` groups admissions by `caseId`
  ($O(N)$) and `publicationsByBinding` groups publications by
  `[runId, caseId, corpusDigest, configurationDigest, headDigest]` ($O(P)$).

For each discipline $d$, subset selection and `missingMappingCount` accumulation
visit only the assigned cases, mappings, admissions, publications, and completed
`(run, case)` pairs in $S_d$ with $O(1)$ map lookups for `(runId, caseId)` mappings.
This removes the previous repeated full scans of `memberships`, `mappings`,
`admissions`, `publications`, and the per-case linear `input.mappings.find(...)`
search ($O(\sum_d |G_d| \cdot M)$).

The canonical `reviewLatencyByPullRequest` helper is unchanged: it still validates
the entire evidence set before discipline subset selection and is still invoked once
per discipline with the discipline's selected subsets and the shared `input.receipts`.
The indexing step itself runs in $O(A + R + M + N + P + \sum_d |S_d|)$ time and
$O(A + R + M + N + P)$ memory; overall wall-clock work also includes the existing
per-discipline receipt validation performed by `reviewLatencyByPullRequest`.
