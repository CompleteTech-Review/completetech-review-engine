# AccessFirst aggregate checkbox state corpus v1

Run the seven synthetic PRs from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/aggregate-checkbox-state-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The [internal mapper](../architecture/aria-checkbox-group-state.md) already
resolves IDs within a document and limits diagnostics to changed parent lines.
The [corpus](../../fixtures/evaluation/aggregate-checkbox-state-v1/corpus.json)
adds independent, literal labels for every evaluation and diagnostic.

In one PR, Inbox and Search reuse the IDs `all`, `open` and `archived`. Both
parents declare `mixed`. Inbox has two checked children and expects `true`,
while Search has two unchecked children and expects `false`. Another PR leaves
the parent checked after one child is unchecked. Updating that parent to
`mixed` at the same location clears the diagnostic.

Three evaluations remain inconclusive. Membership is incomplete in one, a
child exists only in another document in the second, and a child has an
unknown state in the third. None supplies an expected parent state. Treating
the unknown child as unchecked would create a spurious mismatch. The mapper
skips the final group because `aria-controls` alone cannot confirm aggregation.

## Results

The focused replay matched all eight evaluations. Each diagnostic must match
one label in the same PR, including document, parent ID, declared and expected
states, changed line, path, column, rule, mapping, finding type, WCAG 4.1.2
and Tier 0 evidence. Only diagnostics enter precision and recall.

| Replay                               | True positives | False positives | Misses | Precision | Recall |
| ------------------------------------ | -------------: | --------------: | -----: | --------: | -----: |
| Original PRs                         |              3 |               0 |      0 |      1.00 |   1.00 |
| One result moved to the corrected PR |              2 |               1 |      1 |       2/3 |    2/3 |

The second run changes only the PR ID on the stale checked result. The scorer
counts a miss on the original PR and an extra diagnostic on the corrected PR.

These measurements cover only normalized synthetic inputs to
`mapAriaCheckboxGroupState`. The fixture supplies provenance and rule mappings.
The replay runs no accessibility tool or browser and cannot establish source
extraction accuracy, runtime behavior or WCAG conformance. External corpus
evaluation, an owner-approved AccessFirst floor and a CI regression gate
remain outside this replay.
