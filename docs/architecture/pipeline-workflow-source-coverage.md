# PipelineGuard workflow source coverage

`projectPipelineWorkflowSourceCoverage` is an internal offline helper that joins
`runPipelinePackReports` output, `projectPipelineRunHistory`, and a caller-supplied
trusted mapping of GitHub Actions workflow IDs to repository paths. It shows which
changed workflow files have both static analysis (`actionlint` and `zizmor`) and
Actions run history for the reviewed head SHA.

## Separation of signals

- `actionlint`, `zizmor`, and workflow run history status are reported in separate
  fields.
- `hadolint` observations are partitioned into `dockerfileObservations` and
  `nonDockerfileObservations`. Hadolint never satisfies `actionlint` or `zizmor`
  coverage for a workflow file.
- Executed static diagnostics preserve `source: 'static_tool'` and
  `evidenceLevel: 'static_tool'`.
- `testReproductionInferred` is always `false`. Neither static analysis nor Actions
  run history is upgraded into reproduced test evidence.

## Coverage and fail-closed rules

- **Explicit empty coverage:** A successful empty report marks a workflow tool slot
  `unconfirmed` unless the caller explicitly lists the file in `coveredFiles`.
- **Failed tool slots:** Failed pack outcomes remain `failed` with their reason; a
  matching Actions run history entry never fills a failed or missing tool slot.
- **Unrelated heads and repositories:** Pack outcomes from another head SHA are
  marked `wrong_head` and counted in `ignoredOtherHeadToolCount`. Run history
  records from another head SHA are excluded via `projectPipelineRunHistory` and
  counted in `ignoredOtherHeadRunCount`. Records from another repository fail closed
  with `invalid_scope`.
- **Renamed and unmapped paths:** Ownership relies solely on the trusted mapping
  supplied for the reviewed head. Renamed old paths without a mapping entry remain
  `unmapped` and do not receive guessed history.
- **Ambiguous ownership:** When multiple workflow IDs map to the same path, or one
  workflow ID maps to multiple paths, the affected entries are marked `ambiguous`
  and never receive run history. Unambiguous sibling workflows remain evaluable.
- **Pending reruns and truncated history:** `pending` reruns keep `history.status`
  as `'pending'` independently of static coverage. Truncated history marks
  `history.status` as `'incomplete'` and sets `hasStaticAndHistory` to `false`.

## Offline limits

This module is not exported from the package entry point. It operates strictly on
local normalized fixtures and caller-authorized inputs. It does not fetch Actions
runs from GitHub, execute `actionlint`, `zizmor`, or `hadolint`, resolve workflow
renames from git history, or run deployment/smoke tests. Live sandbox execution,
trusted workflow-ID mapping resolution, and end-to-end orchestration remain open
for integration owners.
