# JourneyWise journey event bypass corpus v1

[`fixtures/evaluation/journey-event-bypass-v1/corpus.json`](../../fixtures/evaluation/journey-event-bypass-v1/corpus.json)
contains four synthetic before/after checkout graph pairs for
`compareJourneyEventPathCoverage`. The added-shortcut case has two previously
reachable success terminals, a retry loop, and an exit disconnected from the start.
The other pairs cover moving emission to a common transition, a bypass that existed
before the change, and an after graph with a missing emission inventory.

Expected finding labels were authored independently and include case, flow, event,
and success terminal identity. The Vitest replay checks those identities one to one.
It also replays every reported bypass witness against the after graph's supplied
transitions, confirming that each edge exists, has a known emission inventory, emits
no target event, and ends at the labeled success terminal. Reversing transition order
must preserve each result.

The three complete cases contain two independently labeled findings. The comparison
produces 2 true positives, 0 false positives, and 0 misses: precision is 2/(2+0) =
1.00 and recall is 2/(2+0) = 1.00. The missing-inventory case is counted separately
as one indeterminate case; it cannot count as a clean result or enter either metric
denominator. This is local corpus precision and recall, not a quality floor.

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-event-bypass.test.ts --maxWorkers=1
```

## Scope and limits

The fixture measures only offline, caller-normalized graph comparison. The result is
model-inferred reachability evidence; the replay verifies the witness against the
same supplied transitions and does not establish actual runtime emission. Extraction
completeness, live JourneyWise execution, external corpora, an owner-approved floor,
and a production regression gate remain unmeasured or open. No production code or
approved floor is changed.
