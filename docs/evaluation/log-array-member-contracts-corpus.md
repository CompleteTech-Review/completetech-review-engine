# SignalWatch log array member contracts corpus v1

The four synthetic revisions in
[corpus.json](../../fixtures/evaluation/log-array-member-contracts-corpus-v1/corpus.json)
exercise [the existing array element comparator](../architecture/log-array-element-contracts.md)
on normalized schemas for a `dispatch` event.

In the breaking revision, the batch, each job and each attempt start with a
required numeric `code`. The batch keeps its contract. The job makes `code`
optional and the attempt changes it to a string. Moving the required `region`
from each attempt to the batch still loses the guarantee at
`["batch", "jobs", "[]", "attempts", "[]", "region"]`, even though the job also
retains its own `region`.

| Revision                    | Observed result                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `nested-member-loss`        | Three losses at the affected depths                                                  |
| `optional-member-additions` | Reordering fields and adding optional job and attempt fields produced no diagnostics |
| `remove-required-jobs`      | One removal at `["jobs"]` and none for its required descendants                      |
| `heterogeneous-attempts`    | One inconclusive `heterogeneous-tuple` at `["jobs", "[]", "attempts", "[]"]`         |

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-array-member-contracts-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches each diagnostic once against independently written labels
within its revision. Identity includes the event, diagnostic code, ordered path
segments and any before and after types or inconclusive reason. Each `[]` is a
separate segment. The test checks the tuple result separately and excludes it
from both the clean controls and the rates.

Across the three complete comparisons, the replay measured **4 true positives,
0 extras and 0 misses**. Precision was 4/(4+0) = 1.00 and recall was 4/(4+0) = 1.00.
In the breaking revision alone, substituting the job path for the attempt type
change or dropping one array boundary each yielded 2 matches, 1 miss and 1 extra.
Repeating the array removal diagnostic also cost one extra.

These results cover only the local static comparator on synthetic schema metadata.
They give no estimate of live logging or full SignalWatch performance. External
corpus replay, an owner-approved quality floor and CI regression policy remain
outside this evaluation.
