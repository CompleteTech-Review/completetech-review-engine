# PerfLens JMH profiled secondary metric comparison

`assessPerfLensJmhSecondaryEnvironmentFit` is a private offline projection in
`packages/review/src/perflens-jmh-environment-fit.ts`. It shares the normalized
environment profile matching logic with `assessPerfLensJmhEnvironmentFit`, while
preserving the existing primary score entry point and keeping both helpers
unexported from `@ctr/review`.

Before any early return, the shared helper validates the comparison `scope`,
`finding` (including `evidenceLevel`), and that `finding.headSha` matches
`scope.headSha`. It then matches independently supplied base and candidate
environment identities on `repositoryId`, `installationId`, `reviewedHeadSha`,
selected `benchmark`, and revision.

- Conflicting duplicate profiles for either bound side are rejected.
- Missing or stale profile identities return an unknown, incomplete assessment
  with no evidence references and preserve the finding's existing evidence
  level.
- Differences in `runtimeId`, `harnessId`, or `machineProfileId` return an
  inconclusive assessment with no evidence references and preserve the finding's
  existing evidence level.
- When both profiles match, selection and binding checks are delegated to
  `assessPerfLensJmhSecondaryMetric`, which evaluates only the requested exact
  secondary metric key and ignores unrelated primary scores and raw profiler
  metadata.

Neither card nor summary output includes machine profile identifiers, runtime
details, JVM arguments, host names, or raw profiler metadata.

## Scope and limits

These bounded offline helpers do not execute JMH or Java, introduce new
thresholds, authenticate reports, contact live CI systems, or add public package
exports. Callers remain responsible for authorizing and binding environment
identities and comparison outcomes to the reviewed execution.
