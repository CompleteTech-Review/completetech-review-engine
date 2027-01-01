# SignalWatch promtool rule coverage corpus v1

This local synthetic corpus sends fictional head-bound inventories and independently
labeled normalized invocation results through `projectPromtoolRuleEvidence`. It
covers same-basename files in different directories, an executed clean rerun, missing
file output, conflicting reports, a stale revision, skipped execution and a failed
empty invocation. No promtool process or external report format is used.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/promtool-coverage-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact case ID set and matches each file status and diagnostic
against its independent labels. Diagnostic matching consumes each label once. A
wrong location produces one extra and one miss and fails the assertion. Across
checked output, the corpus has 2 true positive diagnostics, 0 extras and 0 misses,
for precision 1 and recall 1. Checked-file coverage is reported separately: 6 of 13
inventoried files (6/13). One stale-revision case is unavailable because the
projector rejects the mismatched invocation head. Skipped, failed, conflicting and
missing-output files do not count as checked; in particular, a failed empty
invocation contributes no checked files and cannot increase coverage.

These measurements cover only the local pure projection of synthetic normalized
values. They do not run promtool, test normalization or execution binding, or
measure the complete SignalWatch agent. The companion evaluation repository,
quality floors and CI regression policy remain untouched and open.
