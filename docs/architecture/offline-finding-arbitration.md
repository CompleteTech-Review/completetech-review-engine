# Offline finding arbitration

<!-- ctr-key: CTR-E09-F06 -->

Refs #205 and CTR-REQ-045.

`arbitrateOfflineFinding` is an opt-in `@ctr/review` helper that evaluates one
finding, the producer's vendor identifier, votes for that finding, and an
optional recorded verifier assessment. The helper rejects votes targeting another
finding and producer, verifier, or voting agent IDs that are empty or have
leading or trailing whitespace. The result records the finding ID, head SHA,
severity, evidence level, sorted distinct dissenting agent IDs, and the reason
for the outcome. Evaluation uses only the supplied records and is independent of
vote order.

An `open` or `regressed` finding enters arbitration when any vote disagrees.
Inactive findings and findings without dissent yield `not_disputed`. An active
dispute yields `veto` with an `accepted` consensus outcome when all of these
conditions hold.

- The finding is a `blocker` with `test_reproduced` or `runtime_verified` evidence.
- The assessment confirms the same finding at the same head and cites
  `test_reproduced` or `runtime_verified` evidence.
- The verifier belongs to the `verifier` tier and has a distinct agent and
  vendor from the producer. Vendor identifiers are compared after trimming
  and lowercasing.
- The dissenting agent IDs exclude the verifier.

A veto includes the verifier assessment and its evidence reference. All other
active disputes yield `human_review` with an `inconclusive` consensus outcome.
The rule uses dissent to start arbitration and evidence to decide the outcome,
regardless of how many reviewers agree or disagree.

For a matching review head, callers can pass the result's finding ID, consensus
outcome and reason to `runMockReview` through `consensusSignals` with an actor
and the original votes. Run-level readiness still uses required work, the
blocking policy and dissent. With default policy, the check conclusion depends
on which condition determines readiness. An advisory finding can stay disputed
even when a blocking finding takes precedence for the run.

| Condition                                               | Workflow state      | Check conclusion  |
| ------------------------------------------------------- | ------------------- | ----------------- |
| Unresolved advisory dispute determines readiness        | `disputed`          | `action_required` |
| Blocking finding takes precedence over advisory dissent | `changes_requested` | `failure`         |

Both dry-run payloads use the `COMMENT` event and contain an empty `writes` list.

The result records caller-supplied evidence and provenance in memory. The
full consensus policy set is tracked in #387, which depends on the workflow
gate work in #793. End-to-end arbitration evidence is tracked in #781. Recovery
of Product Spec v1.2 and comparison with the implementation are tracked in #236.

- [Offline arbitration implementation](../../packages/review/src/offline-arbitration.ts)
- [Pure policy tests](../../packages/review/test/offline-arbitration.test.ts)
- [Mock review entrypoint tests](../../packages/review/test/offline-arbitration-entrypoint.test.ts)
