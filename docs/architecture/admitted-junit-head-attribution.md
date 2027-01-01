# Admitted nested JUnit attribution across heads

`apps/api/test/admitted-junit-head-attribution.test.ts` exercises
`createAdmittedEvidenceReportAdapter` through the real evidence runtime and
in-memory metadata, object and key doubles from the API tests. No HTTP routes,
upload formats, authorization rules or production code are changed.

## Scenario

One nested JUnit XML report (`testsuites` > `testsuite` > nested `testsuite`)
is reused verbatim across two authorized heads (`headA` and `headB`) for the
same tenant, review run, artifact, installation and repository. It contains:

- passing, skipped, failed and errored test cases;
- a repeated case name (`rejects invalid input`) in two separate classes
  (`checkout.Pricing` and `checkout.Discounts`);
- absolute `file` attributes under the selected `repositoryRoot` (`/checkout`),
  inherited across the nested suite and overridden on the errored case.

Only the admitted changed-file ranges differ between the two heads:

| Head    | Changed ranges                                                            | `failingOnChangedLines` |
| ------- | ------------------------------------------------------------------------- | ----------------------- |
| `headA` | `test/checkout.test.ts` lines 12-22, `test/discounts.test.ts` lines 10-15 | `1`                     |
| `headB` | `test/discounts.test.ts` lines 28-32, `test/coupons.test.ts` lines 40-45  | `2`                     |

## Verified checks

- Both authorized ingestions store ready metadata and encrypted objects under
  their respective head keys. Downloaded normalized artifacts keep identical
  case identities, normalized relative paths, lines, statuses and messages; only
  each case's `change` attribution and `summary.failingOnChangedLines` change
  with the admitted ranges.
- Crossing the two head selections (`bindingA` with `selectionB`, and `bindingB`
  with `selectionA`) while holding the artifact and repository constant fails
  with `EvidenceRuntimeError('invalid')` before `runtime.ingest`.
- Changing only `changedFilesHeadSha`, `installationId`, `repository` or
  `repositoryId` fails with `EvidenceRuntimeError('invalid')` before
  `runtime.ingest`.
- In every rejected case, the metadata and object stores keep only the prior
  authorized entry with no additional stored evidence.

## Offline limits

The JUnit bytes, bindings and selections are synthetic, and metadata, object
and key storage run in memory. Live GitHub Actions OIDC identity, current-head
authority, revocation through durable storage (#610 and #611), HTTP routing for
non-SARIF reports and companion Action integration (#612) remain open and
require owner decisions and live integration testing.

Run the test after building API dependencies:

```sh
pnpm --filter @ctr/api test test/admitted-junit-head-attribution.test.ts --maxWorkers=1
```
