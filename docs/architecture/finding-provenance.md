# Finding vote provenance

A finding vote has one authoritative identity: its tenant, review run, review-run agent
and agent manifest. Those columns bind the vote to the run and to the agent execution
that produced it.

`finding_votes.model_invocation_id` is optional. When present, the composite foreign key
requires the invocation to belong to the same tenant and review run. The invocation's own
`agent_manifest_id` is **advisory within the run**: one run may share a model call across
several agents (for example, a verifier citing the same completion as the primary agent).
The vote's `review_run_agent_id` and `agent_manifest_id` remain the authoritative
exact-call identity, so the invocation link does not widen the run boundary.

The database tests pin this decision:

- a vote linked to an invocation from another review run is rejected;
- a vote linked to an invocation whose `review_run_id` is null is rejected;
- a vote linked to a same-run invocation produced under a different agent manifest is
  accepted;
- an invocation linked to a retained vote cannot be deleted or moved to another or a
  null review run while that vote remains.

## Decision input correspondence

Migration 0011 and the core `ModelVoteSchema` describe different boundaries. A
persisted row's `finding_id` corresponds to `findingId`. Its `vote`,
`severity`, `confidence` and `rationale` retain their names, while
`evidence_level` corresponds to `evidenceLevel`. The database requires these
assessment fields, while core accepts omission of severity, evidence level,
confidence and rationale for existing callers.

Core requires a nonempty `agentId`. The vote row holds run-agent and manifest
UUIDs, but does not directly define the core agent identifier. A future reader
must obtain the intended identifier from an established runtime contract. It
must not infer it from a UUID or substitute a placeholder. The row's `id`,
`tenant_id`, `review_run_id`, `review_run_agent_id`, `agent_manifest_id`,
`model_invocation_id`, `idempotency_key`, `details` and `created_at` have
no direct fields in `ModelVoteSchema`. Their omission from a decision input
does not remove the need to retain and validate provenance at the persistence
boundary.

The synthetic decision test illustrates the assessment field correspondence.
The runtime reader and persisted-row integration remain future work.

## Duplicate findings

Findings that share a fingerprint are the same review item seen by more than one model
turn. `computeAgentDecision` merges each fingerprint group before evaluation. The
canonical finding is a group member that blocks under the active policy, if any;
otherwise the highest severity, then evidence rank, then confidence, then the
lexicographically smallest ID. Merging selects an existing finding rather than combining
fields, so a hybrid cannot become blocking when no individual finding would.

Every vote is retained and remapped to the canonical finding ID, so agree, disagree and
abstain counts remain visible in the decision summary. Duplicate input order does not
change the canonical finding or the vote summaries.

## Retention

Findings, evidence, votes, resolution events and consensus decisions use
`ON DELETE RESTRICT` so history survives. A tenant with retained history cannot be hard
deleted until a retention/purge path exists; the tenant-deletion test asserts the finding
to tenant RESTRICT edge directly, separately from the ledger append-only guard.
