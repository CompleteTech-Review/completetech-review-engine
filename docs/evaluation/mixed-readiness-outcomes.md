# Mixed readiness outcomes (offline ShipReady acceptance evidence)

Refs #436, #391; `CTR-E12-F06-T05`, `CTR-E10-F01-T02`.

This note documents the separate synthetic fixture
[`mixed-readiness-v1.json`](../../packages/evaluation/test/fixtures/mixed-readiness-v1.json)
and its regression suite
[`mixed-readiness-outcomes.test.ts`](../../packages/evaluation/test/mixed-readiness-outcomes.test.ts).
It extends offline ShipReady readiness-policy evidence beyond the pinned
[`readiness-policy-v1.json`](../../fixtures/evaluation/readiness-policy-v1.json)
smoke corpus without modifying the smoke fixture, publisher, CI or live events.

The fixture uses the existing `readiness-policy-v1` schema accepted by
`parseReadinessCorpus` and replays every case through `runReadinessEvaluation`
(`runMockReview` plus `renderDryRunPayload` with a fixed in-process synthetic
gateway and silent telemetry). It retains all five required classes (`pass`,
`advisory`, `block`, `inconclusive`, `fail_closed`).

## Case matrix

| Case ID                                  | Class          | Finding                  | Required work       | Consensus                     | Failure mode                | Event policy   | Workflow state        | Conclusion        | Completion       | Blocking | Human   | Dry-run event     |
| ---------------------------------------- | -------------- | ------------------------ | ------------------- | ----------------------------- | --------------------------- | -------------- | --------------------- | ----------------- | ---------------- | -------- | ------- | ----------------- |
| `completed-pass-comment-only`            | `pass`         | `none`                   | `completed`         | `[]`                          | `fail_closed`               | `comment_only` | `approved`            | `success`         | `complete`       | `false`  | `false` | `COMMENT`         |
| `completed-pass-state-driven-preview`    | `pass`         | `none`                   | `completed`         | `[]`                          | `fail_closed`               | `state_driven` | `approved`            | `success`         | `complete`       | `false`  | `false` | `APPROVE`         |
| `completed-advisory-comment-only`        | `advisory`     | `advisory`               | `completed`         | `[]`                          | `fail_closed`               | `comment_only` | `approved_with_notes` | `success`         | `complete`       | `false`  | `false` | `COMMENT`         |
| `model-inferred-blocker-only`            | `advisory`     | `model_inferred_blocker` | `completed`         | `[]`                          | `fail_closed`               | `comment_only` | `approved_with_notes` | `success`         | `complete`       | `false`  | `false` | `COMMENT`         |
| `completed-blocker-comment-only`         | `block`        | `blocker`                | `completed`         | `[]`                          | `fail_closed`               | `comment_only` | `changes_requested`   | `failure`         | `complete`       | `true`   | `false` | `COMMENT`         |
| `completed-blocker-state-driven-preview` | `block`        | `blocker`                | `completed`         | `[]`                          | `fail_closed`               | `state_driven` | `changes_requested`   | `failure`         | `complete`       | `true`   | `false` | `REQUEST_CHANGES` |
| `disputed-finding-inconclusive`          | `inconclusive` | `advisory`               | `completed`         | `["inconclusive"]`            | `fail_open`                 | `comment_only` | `disputed`            | `action_required` | `awaiting_human` | `true`   | `true`  | `COMMENT`         |
| `disputed-finding-sticky-accepted`       | `inconclusive` | `model_inferred_blocker` | `completed`         | `["inconclusive","accepted"]` | `fail_closed`               | `state_driven` | `disputed`            | `action_required` | `awaiting_human` | `true`   | `true`  | `COMMENT`         |
| `blocker-missing-tool-fail-closed`       | `fail_closed`  | `blocker`                | `missing_tool`      | `[]`                          | `fail_closed`               | `comment_only` | `incomplete`          | `action_required` | `incomplete`     | `true`   | `true`  | `COMMENT`         |
| `blocker-missing-tool-fail-open`         | `fail_closed`  | `blocker`                | `missing_tool`      | `[]`                          | `fail_open`                 | `state_driven` | `incomplete`          | `action_required` | `incomplete`     | `true`   | `true`  | `COMMENT`         |
| `blocker-missing-tool-mandatory`         | `fail_closed`  | `blocker`                | `missing_tool`      | `[]`                          | `fail_closed_for_mandatory` | `comment_only` | `incomplete`          | `action_required` | `incomplete`     | `true`   | `true`  | `COMMENT`         |
| `blocker-failed-specialist-fail-closed`  | `fail_closed`  | `blocker`                | `failed_specialist` | `[]`                          | `fail_closed`               | `comment_only` | `failed`              | `failure`         | `failed`         | `true`   | `false` | `COMMENT`         |
| `blocker-failed-specialist-fail-open`    | `fail_closed`  | `blocker`                | `failed_specialist` | `[]`                          | `fail_open`                 | `state_driven` | `failed`              | `failure`         | `failed`         | `true`   | `false` | `COMMENT`         |
| `blocker-failed-specialist-mandatory`    | `fail_closed`  | `blocker`                | `failed_specialist` | `[]`                          | `fail_closed_for_mandatory` | `comment_only` | `failed`              | `failure`         | `failed`         | `true`   | `false` | `COMMENT`         |

## Policy checks covered

- **Mandatory failures cannot turn green under `fail_open`.** Pairing a static
  `blocker` with `missing_tool` yields `incomplete` / `action_required` /
  `blocking: true` / `requiresHuman: true`; pairing it with `failed_specialist`
  yields `failed` / `failure` / `blocking: true` / `requiresHuman: false`. All
  three failure modes (`fail_closed`, `fail_open`, `fail_closed_for_mandatory`)
  keep the check non-green and the dry-run event `COMMENT`.
- **Model-inferred severity alone stays non-blocking.** A
  `model_inferred_blocker` with completed work yields `approved_with_notes`,
  `success`, `blocking: false`, `COMMENT`, and stays in lifecycle state
  `verification`.
- **Disputed findings stay sticky.** An `inconclusive` consensus signal yields
  `disputed` / `action_required` / `awaiting_human` / `blocking: true` /
  `requiresHuman: true` / `COMMENT`, including when followed by `accepted`
  (where the finding lifecycle moves to `confirmed` while workflow readiness
  remains `disputed` with reason `explicit consensus was inconclusive`).
- **`comment_only` stays `COMMENT` even for a blocking decision.** The completed
  blocker control under `comment_only` produces `changes_requested`, `failure`,
  `blocking: true`, and `COMMENT`.
- **`state_driven` is exercised only as an offline preview under
  [ADR 0003](../adr/0003-approve-capability.md).** `completed-pass-state-driven-preview`
  plans `APPROVE` and `completed-blocker-state-driven-preview` plans
  `REQUEST_CHANGES` strictly in memory (`dryRun: true`, `actualWrites: 0`,
  `approvePlans: 1`). This does not enable or authorize live `APPROVE` /
  `REQUEST_CHANGES` publishing or organization opt-in.
- **Mutation sensitivity.** Changing a single expected field
  (`checkConclusion` on `blocker-missing-tool-fail-open` from `action_required`
  to `success`) records `mismatches: ['checkConclusion']`, flips
  `policyFloor.status` to `failed` (13/14 matched), and leaves
  `reviewedWorkflows` unchanged (`approved: 4`, `nonapproved: 10`).

## Limits

This fixture is offline synthetic policy regression evidence only. It reports
`modelQuality: not_measured` and does not establish live provider quality,
organization opt-in publishing under #391, or a decision to supersede ADR 0003.
Any change to v1 publication policy requires an owner decision and a new ADR.
