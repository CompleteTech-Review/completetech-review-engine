# PolicyAudit SPDX reference scope corpus v1

The [six synthetic cases](../../fixtures/evaluation/spdx-reference-scope-corpus-v1/corpus.json)
replay `compareSpdxDocumentReferenceBindings` on the unchanged expression
`DocumentRef-orbit:LicenseRef-iris`. In `shared-alias-changes`, three source
documents bind that pair independently.

| Source       | Package version    | Expected result                               |
| ------------ | ------------------ | --------------------------------------------- |
| `north.spdx` | `lumen-reed@1.0.0` | Namespace changes from `amber` to `ochre`     |
| `south.spdx` | `lumen-reed@2.0.0` | Checksum label changes from `dune` to `shell` |
| `west.spdx`  | `lumen-reed@3.0.0` | No change                                     |

Reordering unchanged bindings and editing an unused `LicenseRef-reed` each
produce a clean comparison. A duplicate north binding before the edit and an
absent south binding after it each make their own case inconclusive. A matching
alias in the other document cannot fill the gap. Moving the same observation
from north to south also stays inconclusive with `source-document-changed`,
even though both bindings exist. All three cases produce zero changes.

## Local replay

Run the focused suites from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/spdx-reference-scope-corpus.test.ts test/spdx-document-reference-binding.test.ts --maxWorkers=1 --reporter=verbose
```

The fixture supplies independent literal labels. Each prediction can consume
one matching label in its case. A change must match the source, package name
and version, reference pair, both identity values before and after, change flags
and sorted union of affected files without duplicates. The suite checks status
per case and scores diagnostics separately. Clean cases add no positive labels.
Precision divides matches by predictions. Recall divides matches by labels.

| Replay                        | Matches | Extras | Misses |  Precision |     Recall |
| ----------------------------- | ------: | -----: | -----: | ---------: | ---------: |
| Changes                       |       2 |      0 |      0 | 2/2 (100%) | 2/2 (100%) |
| Inconclusive diagnostics      |       3 |      0 |      0 | 3/3 (100%) | 3/3 (100%) |
| Changes with one wrong source |       1 |      1 |      1 |  1/2 (50%) |  1/2 (50%) |

The last row changes only the first prediction's source from `north.spdx` to
`south.spdx`. Repeating the first prediction in place of the second also earns
only one match.

These results measure local agreement with invented labels. The helper treats
namespaces and checksum identities as opaque strings. The replay fetches no
documents, verifies no checksums and makes no licensing or compliance decision.
It leaves external evaluation, agent quality floors and release gates unchanged.
