# Developer feedback signals

Issue [#782](https://github.com/CompleteTech-Review/completetech-review-engine/issues/782) (`CTR-E09-F07-T01`) captures what developers do with published findings and feeds it into per-agent precision. This page records what exists offline, which test proves each acceptance criterion, and what stays open.

## What exists

| Part                             | Where                                           |
| -------------------------------- | ----------------------------------------------- |
| Signal contract and polarity     | `packages/core/src/feedback-signals.ts`         |
| GitHub payload mappers           | `packages/github-app/src/feedback-signals.ts`   |
| Per-agent precision from signals | `packages/evaluation/src/feedback-precision.ts` |
| Tests across the three           | see the table below                             |

The mappers are a separate export, `@ctr/github-app/feedback-signals`, and are not part of the main entry point.

## Signals and what they count for

| Signal                   | Source                                            | Counts as                                        |
| ------------------------ | ------------------------------------------------- | ------------------------------------------------ |
| Thread resolved          | `pull_request_review_thread` webhook              | `resolve`: accepted                              |
| Thread reopened          | `pull_request_review_thread` webhook              | `reopen`: withdraws an earlier thread resolution |
| Applied suggestion       | A verified human-authored replacement (see below) | `suggestion_applied`: accepted                   |
| Reaction                 | REST listing of comment reactions                 | `thumbs_up` accepted, `thumbs_down` rejected     |
| Dismissed review         | `pull_request_review` webhook                     | `override`: recorded, not scored                 |
| Command or API dismissal | Not mapped yet (other issues)                     | `dismiss` / `false_positive`: rejected           |

For an applied suggestion, a human-authored commit's parent diff must show the original reviewed lines replaced by the suggestion at the anchor, and the resulting file must match the suggestion at the anchor. The caller supplies and verifies this evidence; see the [mapper contract](../../packages/github-app/README.md#feedback-signals).

Only signals from `user` actors are scored. A signal is refused unless it names a finding, and the agent is taken from that finding, never from the signal. Bots, objects this installation did not publish, and reactors outside the caller's eligible set produce no signal. Webhook senders and reaction users with the `ghost` login produce no signal.

For applied suggestions, the caller must verify human authorship and exclude the `ghost` account before supplying the author ID and bot flag used by the mapper.

## Acceptance criteria

| Criterion                            | Status on main | Evidence                                                                                                                                                                                                           |
| ------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Each signal is linked to its finding | Met offline    | `packages/core/test/feedback-signals.test.ts` (a signal without a finding fails), `packages/github-app/test/feedback-signals.test.ts` (each mapper), `packages/evaluation/test/webhook-feedback-precision.test.ts` |
| Signals feed per-agent precision     | Met offline    | `packages/evaluation/test/feedback-precision.test.ts`, `composed-suggestion-feedback.test.ts`, `webhook-feedback-precision.test.ts`                                                                                |

"Met offline" means met for synthetic payloads and caller-supplied indexes. No live GitHub delivery was exercised.

## Open

These need the live webhook and publisher runtime, or a decision by the owner, and are not part of this change:

- Webhook and runtime wiring, and reaction polling.
- Deriving the eligible reactor set (PR author plus permission-checked collaborators).
- A trusted event time for thread and dismissal signals. They carry receipt time today, so ordering across sources is approximate.
- Persistence under the append-only `feedback_signals` table, including the stored vocabulary for `suggestion_applied` and `override`, and how a withdrawn reaction is recorded.
- Enabling suggestion capture once the composer publishes suggestion blocks in production.
- Whether a dismissed review (`override`) should ever count for or against a finding.
- Evaluation-gate integration.
