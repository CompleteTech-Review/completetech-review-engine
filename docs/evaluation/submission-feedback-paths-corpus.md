# JourneyWise submission feedback paths corpus v1

The [local corpus](../../fixtures/evaluation/submission-feedback-paths-corpus-v1/corpus.json)
contains four synthetic pairs of complete, unconditional journey graphs for
[`detectJourneySuccessWithoutFeedback`](../architecture/journey-success-without-feedback.md)
version `1.0.0`. The expected labels come from tracing the routes by hand,
independently of the checker output.

## Cases

- In **`shared-success-shortcut`**, both forms reach `saved`. Its feedback covers
  `save-contact` alone. The `save-address` marker on the form comes too early.
  The retained address submission moves from line 12 to line 18 of
  `src/forms/address.ts`. Its new shortest unacknowledged path is
  `address-pending → check → saved`. Users can still retry from `check` or
  follow the longer route through `address-notice`.
- In **`tied-shortcuts`**, after `send-message` at `src/forms/message.ts:31`,
  `pending → inbox → sent` and `pending → outbox → sent` both skip the
  delivery receipt. The archive bypass takes an extra step. Sorted node IDs
  select `inbox` even though the fixture lists `outbox` first.
- **`acknowledged-shortcut`** adds feedback for `save-address` on `saved`.
  That covers the shortcut and keeps both forms clean.
- In **`branch-notices`**, the profile form can show a banner or a toast. Each
  route acknowledges `save-profile` before merging at `saved`.

The replay checks the retained submission by `(from, to, actionId)` and traces
each path from its first post-submission node to a declared success. Reversing
nodes, edges, feedback markers and destinations in both revisions preserves
the entire result.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/submission-feedback-paths-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Each observation can consume one label with the same case ID, finding code,
action ID, current submission file and line, ordered node path and evidence
level. Both clean cases produced zero findings. Each substitution below changes
one expected label while keeping the observations unchanged.

| Replay                              | True positives | False positives | Misses | Precision |    Recall |
| ----------------------------------- | -------------: | --------------: | -----: | --------: | --------: |
| Original labels                     |              2 |               0 |      0 | 2/2 (1.0) | 2/2 (1.0) |
| Substitute the outbox path          |              1 |               1 |      1 | 1/2 (0.5) | 1/2 (0.5) |
| Substitute the baseline line number |              1 |               1 |      1 | 1/2 (0.5) | 1/2 (0.5) |
| Duplicate one observation           |              2 |               1 |      0 |       2/3 | 2/2 (1.0) |

These scores measure the offline checker on normalized graphs only. Evidence
remains `model_inferred`. Source extraction, rendered UI and JourneyWise agent
quality remain unmeasured. The external `completetech-review-evals` corpus,
per-agent floor and regression policy are unchanged.
