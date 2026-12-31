# ResilienceGuard wrapped terminal causes corpus v1

`fixtures/evaluation/wrapped-terminal-causes-corpus-v1/corpus.json` contains
nine hand-labeled, synthetic inputs for
[`analyzeRetryTerminalWrapperPropagation`](../architecture/retry-terminal-wrapper-propagation.md)
version `1.0.0`. The existing checker follows explicit translations within an
operation. This replay measures how accurately it identifies the terminal cause
behind a retry and traces the route to the outer policy.

## Cases

| Case                            | Expected outcome                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `three-wrappers`                | One decline crosses three wrappers and reaches two matching policies in one witness.                                             |
| `converging-causes`             | Bank and wallet rejections produce two witnesses with the same error names. The bank timeout shares the route and produces none. |
| `shared-error-names`            | Reserve and release use the same layers and errors. Only reserve retries the wrapped error.                                      |
| `outer-terminal-handler`        | A terminal outer classification stops the path even with a matching retry list.                                                  |
| `retryable-origin`              | A transient timeout reaches the retry policy without a terminal cause.                                                           |
| `missing-operation-translation` | A refund translation cannot bridge the gap in charge.                                                                            |
| `missing-layer-translation`     | Neither a different layer with the same error nor a different error at the same layer completes the path.                        |
| `conditional-middle`            | The incomplete witness stops at the conditional translation.                                                                     |
| `conditional-sibling`           | One incomplete branch and one confirmed retry share a terminal origin.                                                           |

The first entries in `layerChain`, `errorChain` and `sources` identify the origin
within the labeled operation. Each confirmed hop adds the translation source and
the destination classification source. Policy sources follow in `policyIds`
order. The test checks these bindings against the input and compares every
diagnostic with the literal labels, including after reversing input order.
Separate controls connect the missing routes by changing just the operation,
layer or error on an unrelated translation.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/wrapped-terminal-causes-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

All 14 tests passed. The scorer matches `terminal-retried-after-wrapping`
diagnostics one to one within each case by code, operation, ordered error chain,
ordered policy IDs, full ordered source coordinates, evidence level and checker
version. Precision is matches divided by observed confirmations. Recall is
matches divided by labeled confirmations. Both incomplete witnesses matched
separately and contribute to neither rate. The four clean cases emitted no
diagnostics.

| Run                                 | True positives | False positives | Misses | Precision | Recall |
| ----------------------------------- | -------------: | --------------: | -----: | --------: | -----: |
| Checked-in labels                   |              5 |               0 |      0 |         1 |      1 |
| Move one origin to the timeout line |              4 |               1 |      1 |       0.8 |    0.8 |
| Swap two translation sources        |              4 |               1 |      1 |       0.8 |    0.8 |
| Repeat one observation              |              5 |               1 |      0 |       5/6 |      1 |

These local results cover normalized `static_tool` evidence only. Source
extraction, live model and pipeline evaluation, and publication to
`completetech-review-evals` remain outside this replay. The owner still needs
to decide the per-agent quality floor and regression gate.
