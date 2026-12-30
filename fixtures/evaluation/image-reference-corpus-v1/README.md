# Documentation image reference corpus v1

Synthetic, offline evaluation corpus for DocSmith's `validateDocImageTargets` helper. No external URLs are fetched, no release thresholds are changed, and no external evaluation repositories are modified.

## Cases

| Case ID                              | What it exercises                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `renamed-directory`                  | Stale path after moving `docs/assets/` to `docs/media/`, alongside the valid new path   |
| `equal-basenames`                    | Two `diagram.svg` files in different directories with different kinds                   |
| `percent-encoded-spaces`             | Percent-encoded spaces decoded against literal-space inventory paths                    |
| `query-and-fragment-variants`        | Query/fragment stripping and non-leakage of raw destination values                      |
| `valid-path-now-non-image`           | Valid repository path whose caller-supplied `kind` is `other`                           |
| `omitted-inventory-entry`            | Target omitted from a complete inventory (`missing-file`)                               |
| `incomplete-and-unknown-kinds`       | Incomplete inventory (`incomplete-inventory`), explicit `unknown`, and omitted `kind`   |
| `external-urls-and-invalid-escape`   | Ignored `https:`, `http:`, and `//` URLs alongside repository escape (`invalid-destination`) |

## Labels

Each entry in `expected` is authored independently of the implementation and contains:

- `caseId`: ID of the parent case in `corpus.json`.
- `classification`: `determinate` for actionable failures (`missing-file`, `non-image-target`, `invalid-destination`) or `unknown` for inconclusive results (`incomplete-inventory`, `unknown-kind`).
- `code`: Exact `DocImageTargetDiagnosticCode` value expected from the validator.
- `linkIndex`: Zero-based index into the case's `links` array.
- `sourcePath`: Repository-relative path of the source document.
- `line`: One-based line number from the link entry.

Precision and recall are scored one-to-one on `determinate` observations only. `unknown` observations are tracked and asserted separately so inconclusive inputs do not inflate or dilute determinate precision and recall.

Each case also lists `sensitiveMarkers` taken from raw destinations (filenames, encoded spaces, query keys/values, fragments, and external hosts). The test suite asserts that none of these substrings appear in the serialized validator output.

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/image-reference-corpus.test.ts --maxWorkers=1
```
