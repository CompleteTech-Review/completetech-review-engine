# Outline doc string bindings corpus v1

The four fictional cases in
`fixtures/evaluation/outline-docstring-corpus-v1/corpus.json` provide
independent literal labels for `analyzeGherkinDocStringBindings`. Expected
labels are authored in the fixture and are not derived from helper output.

## Cases

| Case ID                               | Kind          | What it covers                                                                                                                                                                                                |
| ------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `single-outline-missing-in-one-block` | `defect`      | Single outline with two `Examples` blocks having different headers; `recipient` repeats across steps 7 and 14 and doc string lines 10 and 17, and is omitted only from the second block (`webhook dispatch`). |
| `single-outline-restored-binding`     | `clean`       | Same outline and repeated placeholder with `recipient` restored in `webhook dispatch` (different column order).                                                                                               |
| `literal-angle-brackets-clean`        | `clean`       | Literal angle brackets omitted from caller-supplied `placeholders`, plus an example cell containing `<literal-tag>`.                                                                                          |
| `unavailable-parser-output`           | `unavailable` | `docString.status: "unavailable"` with `reason: "parser_unavailable"` on an outline whose `Examples` header still matches step placeholders.                                                                  |

## Running

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/outline-docstring-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Scoring

Unbound references are scored one to one by `(path, outlineLine, examplesLine,
scenario, examplesName, placeholder)`. Source attribution (`stepLines`,
`docStringLines`, `sources`) is scored separately one to one so a wrong line or
source list fails independently of the unbound placeholder identity.
`unavailableDiagnostics` are scored separately as `doc_string_parse_unavailable`
records.

| Outcome group            |  TP |  FP | Misses | Precision | Recall |
| ------------------------ | --: | --: | -----: | --------: | -----: |
| `unboundReferences`      |   1 |   0 |      0 |       1.0 |    1.0 |
| `sourceAttributions`     |   1 |   0 |      0 |       1.0 |    1.0 |
| `unavailableDiagnostics` |   1 |   0 |      0 |       1.0 |    1.0 |

### Sibling-header contrast

A test-only baseline that pools headers across sibling `Examples` blocks on the
defect case masks the missing `recipient` binding in `webhook dispatch`:

| Detector                               |  TP |  FP | Misses | Precision | Recall |
| -------------------------------------- | --: | --: | -----: | --------: | -----: |
| `analyzeGherkinDocStringBindings`      |   1 |   0 |      0 |       1.0 |    1.0 |
| Sibling-header pooling (test baseline) |   0 |   0 |      1 |    `null` |    0.0 |

## Non-leakage and limits

- Example cell values listed in each case's `forbiddenOutputs` are asserted
  absent from the serialized output.
- The test also injects raw `text`, `content`, and `body` fields onto a copy of
  the defect case and asserts none of them appear in serialized output.
- Outputs remain capped at `model_inferred` and never imply execution, passing,
  failing, or CI verification.
- These scores measure only `analyzeGherkinDocStringBindings` on the four
  synthetic cases. No release floor, evaluation gate, live parser, model run,
  or external service is configured or contacted.
