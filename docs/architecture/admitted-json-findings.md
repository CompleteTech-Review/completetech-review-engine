# Admitted ESLint and Vitest findings

The [report adapter](admitted-evidence-report.md) already checked the selected
repository, run and head. Its JSON tests used empty reports.
`apps/api/test/admitted-json-findings.test.ts` follows populated reports through
`createAdmittedEvidenceReportAdapter`, the real evidence runtime, encrypted
storage and a signed download. The fixture supplies one trusted selection per
artifact and one changed-file list for the reviewed head.

| Executed report | Downloaded result                                                                                                                                   | Source        | Evidence level    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------- |
| ESLint JSON     | `no-debugger` on changed line 8 of `src/total.ts`. The exclusive end at line 9, column 1 leaves line 8 as the last affected line.                   | `static_tool` | `static_tool`     |
| Vitest JSON     | Two named failures in `test/total.test.ts`. One maps to changed line 17. The other has no location and keeps `changed_file` with null line numbers. | `test`        | `test_reproduced` |

A Vitest line identifies the test definition. The [JSON normalizer](json-normalizer.md)
takes `tool.name`, `tool.version`, `tier` and `origin` from the selection. With
`caller_claimed`, the same bytes retain the findings but yield source `model`
and level `model_inferred` despite embedded execution claims. The tests check
the original bytes' digest in the download and the tenant, run, head, artifact
and expiry in the ready metadata.

For each format, changing only the repository ID, run ID, report head or
changed-files head rejects the selection before `ingest`. The metadata and
object stores remain empty.

## Offline limits

The reports and selections are synthetic. The stores and key service run in
memory. These checks assume prior admission and do not establish live OIDC
identity, execution, current-head authority or revocation through storage
(#610 and #611). The owner still needs to define those controls and approve
the upload formats and failure logging. The [HTTP route](evidence-uploads.md)
still accepts raw SARIF only. Supported-runner uploads and failure logs require
verification with the separate companion Action (#612).

Run the adapter checks after building the API dependencies.

```sh
pnpm --filter @ctr/api test test/admitted-json-findings.test.ts test/admitted-evidence-report.test.ts --maxWorkers=1
```
