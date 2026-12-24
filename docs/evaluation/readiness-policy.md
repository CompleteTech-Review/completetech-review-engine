# Versioned readiness policy corpus

Refs #436; `CTR-E12-F06-T05`; CTR-REQ-002/043. This is a bounded current-contract
interpretation of the issue acceptance criteria under the
[replacement engineering contract](../spec/replacement-contract-v1.md), not a
reconstruction of the unavailable Product Spec v1.2 or its figures.

The committed [version 1 corpus](../../fixtures/evaluation/readiness-policy-v1.json)
contains independently authored synthetic inputs and literal expected workflow
state, check conclusion, planned review event, completion, blocking and human
review flags. All five classes (pass, advisory, block, inconclusive, fail-closed)
are required. Change versioned fixtures only through review; incompatible profile
or expected-policy changes require a new version rather than rewriting history.

Build dependencies, then run from the repository root:

```sh
pnpm exec turbo run build --filter=@ctr/evaluation... --concurrency=1
node packages/evaluation/dist/readiness-cli.js fixtures/evaluation/readiness-policy-v1.json
```

The JSON report exits 0 only when every case matches every expected field. A wrong
expectation reports the differing fields and exits 1. Invalid, missing, duplicate,
unsupported or oversized inputs fail closed with exit 1; no case is silently
skipped or assigned an unscored status. The callable `evaluateReadinessCorpus(path)`
returns the same report and input-file SHA-256; callers must enforce
`report.policyFloor.status === 'passed'`. `runReadinessEvaluation(value)` accepts
an already parsed corpus and returns the strict floor without an input-file hash.
The bounded loader accepts one regular UTF-8 JSON file, at most 64 KiB, and 5–32
cases. No referenced file, executable, credentials or gateway selector is accepted.

The replay calls the current `runMockReview` pipeline and `renderDryRunPayload`
composer, using a fixed in-process synthetic gateway and silent telemetry. Thus
core policy derives readiness from actual findings and required-work results;
the runner never constructs actual conclusions from expected values. Policy-declared
missing specialists and explicit failed specialists/tools exercise fail-closed
handling even under requested fail-open. An inconclusive-then-accepted sequence
checks sticky disputed readiness while its finding lifecycle becomes confirmed.
The in-memory `state_driven` preview tests how policy maps to APPROVE and
REQUEST_CHANGES. The v1 consolidated composer always selects COMMENT. Both local
writers require the comment-only policy and event on the serialized artifact.
The evaluation performs no external writes.

`policyFloor` measures **policy testcase correctness**. A correctly expected
failed, incomplete or disputed workflow is a matched testcase and remains a
nonapproved review in `reviewedWorkflows` and each case's actual fields.
`engineExecutionStatus: completed` describes the offline mock pipeline call,
while `actual.workflowState: failed` still describes failed required work.
`publication.approvePlans` counts planned dry-run APPROVE events, never approvals
sent to GitHub. `modelQuality` remains null/not_measured: expected policy matches
are not model precision, recall, specialist conformance, live provider evidence or
production readiness. The existing finding-quality evaluator and its failed-run
semantics, database schema and source activation boundaries remain unchanged.

This profile establishes only deterministic offline policy regression evidence
for #436. Broader ShipReady end-to-end/runtime acceptance, the platform's own PR
model-quality floor and M1/M3 exit outcomes require their separate evidence.
