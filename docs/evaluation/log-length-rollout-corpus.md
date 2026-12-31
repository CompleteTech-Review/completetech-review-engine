# SignalWatch log length rollout corpus v1

The [synthetic corpus](../../fixtures/evaluation/log-length-rollout-corpus-v1/corpus.json)
follows `request.completed` and its `route.label` field. All comparable maxima
are in bytes. The producer expands from 64 to 96. The archive expands from 80
to 96 and the index from 64 to 112.

| Snapshot       | Producer | Archive | Index | Consumers rejecting the maximum |
| -------------- | -------: | ------: | ----: | ------------------------------- |
| base           |       64 |      80 |    64 | None                            |
| producerFirst  |       96 |      80 |    64 | Archive and index               |
| consumersFirst |       64 |      96 |   112 | None                            |
| final          |       96 |      96 |   112 | None                            |
| indexUpdated   |       96 |      80 |   112 | Archive                         |
| priorMismatch  |       80 |      80 |    64 | Index                           |

Deploying the producer first breaks both consumers until they catch up.
Deploying both consumers first keeps both steps compatible. Comparing base
directly with final is also clean, so that comparison alone misses the
temporary break. Equality is safe at the original index and final archive limits.

The test compares the producer maximum with each consumer maximum independently.
A consumer rejects only when the producer exceeds its limit. The fixture stores
these rejection sets and separate hand-written labels for every comparison.
The [comparator](../architecture/log-field-length-compatibility.md) reports one
field diagnostic for a changed bound that leaves a mismatch. At 80 the archive
accepts equality and the index already rejects. Moving from 80 to 96 therefore
reports an existing mismatch even though the archive starts rejecting too.

Updating only the index after the producer moves the tightest limit from the
index to the archive. The existing mismatch remains with an empty cause list
because neither producer widening nor consumer narrowing occurred in this step.
Updating the archive completes the repair. Rolling back just the archive from
the final state creates a new consumer narrowing finding.

## Local replay

Run from the repository root with Node 24 and installed dependencies.

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-length-rollout-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Vitest calls `compareLogFieldLengthCompatibility` and checks the version, status,
`static_tool` evidence ceiling and complete diagnostics. Matching is one to one
within each comparison, including code, state, event, field, unit, four bounds,
causes and both source location arrays. Producer locations follow revision
order. Restrictive consumer locations are sorted by path and line, retaining
both copies when unchanged. Substituting the archive for the stricter index or
reusing the old producer line each gives 0 matches, 1 extra and 1 miss.

Of 13 comparisons, 10 are scored. Five have a labeled diagnostic and five are
clean controls. The replay measured 5 true positives, 0 extras and 0 misses.
Precision is `5 / (5 + 0) = 1.00` and recall is `5 / (5 + 0) = 1.00`.
A missing producer bound and a character limit compared with byte limits both
return no diagnostics but remain unknown. An incomplete inventory returns
`inconclusive`. All three are checked separately and excluded from the rates
and clean count.

This offline replay covers normalized declarations only. It measures neither
live ingestion nor full SignalWatch quality. Companion corpus replay, an
owner-approved floor and a regression gate remain open.
