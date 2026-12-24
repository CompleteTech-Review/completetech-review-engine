# Failure modes: bounded existing contract v1

Refs #877 (`CTR-E13-F06-T03`), #384 and #236; CTR-REQ-016, 017, 030 and 049.

This documents existing deterministic policy and offline publication composition
under the [replacement authority](../spec/replacement-contract-v1.md). Original
Product Spec v1.2 §15 and its figures remain unavailable: no equivalence or recovery
is claimed. Original #877 acceptance is retained for audit: “Matches the §15
rules”; “Covered by tests”. The proposed replacement is to assess the complete
mapping below against its named source and tests, through the proposed
[issue-interpretation record](../governance/campaign-acceptance-interpretations.md).
It changes no runtime behavior and accepts no ADR.

## Inputs, derivation and required work

[`decision.ts`](../../packages/core/src/decision.ts) separates model votes from
policy, evaluates findings through [`policy.ts`](../../packages/core/src/policy.ts),
and records required-tool results. `required` defaults to `true`; only `passed`
satisfies a tool. Failed required tools produce a blocking agent decision; missing
or skipped required tools produce incomplete unless a blocker takes precedence.
Optional tools do not block. Model-inferred evidence never blocks, even with a
relaxed policy; votes are recorded and cannot clear required-work failure.

[`workflow-state.ts`](../../packages/core/src/workflow-state.ts) defaults specialist
results to required, unions them with `requiredSpecialists`, forces roster members
back to required even if supplied as optional, synthesizes absent roster entries
as missing, rejects duplicate specialist IDs and sorts results deterministically.
Only `completed` satisfies a specialist. Its first matching state rule is:

| Order | Condition                                   | Workflow state        |
| ----- | ------------------------------------------- | --------------------- |
| 1     | Required specialist failed                  | `failed`              |
| 2     | Required specialist missing or skipped      | `incomplete`          |
| 3     | Required tool failed                        | `failed`              |
| 4     | Required tool missing or skipped            | `incomplete`          |
| 5     | Blocking finding                            | `changes_requested`   |
| 6     | Explicit human request                      | `human_review`        |
| 7     | Disagree vote                               | `disputed`            |
| 8     | Notes, any finding evaluation or abstention | `approved_with_notes` |
| 9     | No earlier signal                           | `approved`            |

An otherwise approved/approved-with-notes state becomes `incomplete` if the agent
aggregate claims blocking or a non-`non_blocking` outcome without a specific signal.
Thus a missing specialist can precede a failed tool, and required-work states can
precede findings; publication separately carries the blocking-finding signal.
Optional missing/failed/skipped entries alone do not make this derivation fail.

## Mode resolution and every state

[`state-mapping.ts`](../../packages/core/src/state-mapping.ts) defaults the requested
mode to `fail_closed`, `mandatoryAgentAffected` to `true`, and
`blockingFindingPresent` to `false`. Callers must supply actual required-work and
finding facts; a state-only mapping is not execution evidence. The effective mode
is `fail_closed` if requested or mandatory work is affected, otherwise `fail_open`.
`fail_open` and `fail_closed_for_mandatory` therefore resolve identically for safety;
they retain distinct requested-mode records and publisher wording. Introducing a
new customer-visible distinction would require a decision through the ADR process.

| State                 | Base check        | Ideal mapped review | Human flag | Change allowed by modes      |
| --------------------- | ----------------- | ------------------- | ---------- | ---------------------------- |
| `approved`            | `success`         | `APPROVE`           | false      | None                         |
| `approved_with_notes` | `success`         | `COMMENT`           | false      | None                         |
| `changes_requested`   | `failure`         | `REQUEST_CHANGES`   | false      | None                         |
| `disputed`            | `action_required` | `COMMENT`           | true       | None                         |
| `human_review`        | `action_required` | `COMMENT`           | true       | None                         |
| `incomplete`          | `action_required` | `COMMENT`           | true       | Optional work only, as below |
| `failed`              | `failure`         | `COMMENT`           | false      | Optional work only, as below |

| Requested mode              | Mandatory affected       | Effective mode | `incomplete` / `failed`, no blocking finding |
| --------------------------- | ------------------------ | -------------- | -------------------------------------------- |
| `fail_closed`               | Either                   | `fail_closed`  | Base non-passing check                       |
| `fail_open`                 | true (including omitted) | `fail_closed`  | Base non-passing check                       |
| `fail_closed_for_mandatory` | true (including omitted) | `fail_closed`  | Base non-passing check                       |
| `fail_open`                 | false                    | `fail_open`    | `success`, `COMMENT`                         |
| `fail_closed_for_mandatory` | false                    | `fail_open`    | `success`, `COMMENT`                         |

A blocking finding preserves the base non-passing check for incomplete/failed work
even when effective mode is `fail_open`. Modes never relax a dispute, explicit human
review or `changes_requested`. Mapping `blocking` means check conclusion is not
`success`; `requiresHuman` retains the base flag, including `true` for optional
incomplete work whose check passes. No mode turns incomplete/failed into APPROVE.

## Offline composition, acceptance evidence and limits

[`pipeline.ts`](../../packages/review/src/pipeline.ts) supplies policy mandatory
agents as the required roster and defaults to `fail_closed` / `comment_only`.
[`renderDryRunPayload`](../../packages/review/src/publisher.ts) derives affected
work from required specialists not completed or required tools not passed. An
incomplete state with a non-approved aggregate also forces the conservative flag;
adding optional entries cannot explain it away. Blocking findings are passed
separately. Payload and summary retain requested/effective modes, workflow state,
completion and check conclusion; explanatory wording discloses applied fail-open
or required-work refusal. A dry-run payload has no GitHub writes.

The v1 consolidated composer and local artifact writers permit COMMENT only. The
ideal events above are hypothetical policy outputs. `state_driven` is available only
in the in-memory preview. [ADR 0003](../adr/0003-approve-capability.md) is accepted
and prohibits v1 APPROVE capability. This does not establish a live review writer.

| Contract covered                            | Existing test file and cases                                                                                                                                                                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Required tools, evidence floor and votes    | [`decision.test.ts`](../../packages/core/test/decision.test.ts): failed/missing/skipped required tools, optional failure, inferred evidence, votes unable to clear failure                                                                                                       |
| Every workflow state, roster and precedence | [`workflow-state.test.ts`](../../packages/core/test/workflow-state.test.ts): all seven states, absent/forced roster members, duplicate IDs, collisions, inconsistent aggregate and ordering                                                                                      |
| Every mode/state and safety flags           | [`state-mapping.test.ts`](../../packages/core/test/state-mapping.test.ts): every base state; full required/optional incomplete/failed × three modes × blocking-finding matrix; omitted flag, dispute/human request, invalid mode                                                 |
| Offline composition of actual result facts  | [`pipeline.test.ts`](../../packages/review/test/pipeline.test.ts): default COMMENT, required failed/missing/skipped specialist/tool, policy-roster absence, optional failures, unexplained aggregate, blocker plus failure, gateway rejection and persisted dry-run mode records |
| Worker mock result boundary                 | [`mock-stage.test.ts`](../../apps/worker/test/mock-stage.test.ts): failed required work never passes under requested fail-open                                                                                                                                                   |

Bounded acceptance requires these mappings and existing tests to agree at the
reviewed code head, with commands/results recorded separately. Source inspection
and named tests are not a claim that tests ran on a given head. Mock/provider
rejection and dry-run composition do not prove live provider recovery, durable
retries, webhook recovery, a complete DAG or live GitHub effects (CTR-REQ-017).
Authorized fail-closed overrides and audit enforcement (CTR-REQ-030), full budget
enforcement (016), integrated security/publication (049), and parent outcomes
remain separate acceptance work. No override is granted by selecting fail-open;
new security/public behavior requires an ADR, not an interpretation in this file.
