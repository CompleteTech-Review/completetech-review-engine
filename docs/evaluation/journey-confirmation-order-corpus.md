# JourneyWise confirmation order corpus v1

The [synthetic corpus](../../fixtures/evaluation/journey-confirmation-order-corpus-v1/corpus.json)
pairs five before and after graphs with hand-authored labels for
[`compareJourneyConfirmationBypass`](../architecture/journey-confirmation-bypass.md)
version 1.0.0. To replay it from the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-confirmation-order-corpus.test.ts test/journey-confirmation-bypass.test.ts --maxWorkers=1 --reporter=verbose
```

## What counts as a new bypass

The [suite](../../packages/evidence/test/journey-confirmation-order-corpus.test.ts)
matches one observation to one label within a case by flow, start, successful
endpoint and diagnostic code. A successful walk that takes the dependent action
and omits the prerequisite earns `prerequisite-skipped`. If the first prerequisite
comes after the first dependent action, the code is `confirmation-order-bypass`.
A matching bypass in the earlier graph suppresses only that exact combination.

| Case                  | Expected result                                                                                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkout-routes`     | Cart to receipt already skips confirmation. Cart to pickup and express to receipt introduce skips. Cart to receipt also introduces a late confirmation.                                      |
| `cyclic-retry`        | A premature reservation returns to review before approval. Two walks take four steps and a detour takes five. The helper chooses the four-step app retry even when the input order reverses. |
| `shared-endpoints`    | Delivery from draft to done gains both codes. Collection lists done as both success and cancellation. Cancellation prevents credit there and stops traversal to archived.                    |
| `corrected-order`     | Review precedes publication. A second review leaves the first action order intact. The complete revision has zero findings.                                                                  |
| `incomplete-revision` | An apparent shortcut in a partial graph yields one `inconclusive` diagnostic. This case stays outside the clean count and both metric denominators.                                          |

For each witness the suite checks the declared start, each contiguous transition
in the revised flow, absence of cancellation, the successful endpoint and the
first occurrence of each action. A separate depth-first enumeration lists walks
through five edges in both revisions, including repeated states. It checks the
labels against newly reachable combinations and compares each witness length
with the minimum for its combination. Every witness must fit the bound, so the
enumeration covers every shorter candidate. Reversing start, success and edge
lists must preserve the entire result.

## Local results

Across four complete pairs, all three skips and all three late confirmations
matched. Precision was 6/(6 + 0 false positives) = 6/6 and recall was
6/(6 + 0 misses) = 6/6. Swapping only the successful endpoints of the two
checkout skip labels kept the label count and codes unchanged. On that pair,
only the late confirmation still matched. Two false positives and two misses
reduced both precision and recall from 3/3 to 1/3. Duplicating one observation
instead yielded precision 3/4 and recall 3/3.

These results measure the offline helper on normalized fictional graphs.
Evidence remains `model_inferred`. The replay cannot establish runtime behavior,
extraction accuracy or JourneyWise agent quality. External corpus publication,
agent replay, the owner's quality floor and any release gate remain outside this
evaluation for #498 (CTR-E15-F05-T06).
