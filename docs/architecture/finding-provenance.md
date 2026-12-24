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

Core requires a nonempty `agentId`. `readDecisionVotes` validates a trusted catalog
record, checks its identity against the tenant's same-run specialist assignment and
head, and uses the validated manifest key. It returns the mapped vote alongside its
row identity, tenant, run, agent, manifest, invocation, idempotency key, details and
creation time. The persisted finding UUID is the decision finding ID; callers must
use that same ID for their decision findings. A missing or mismatched binding fails
closed. The checked transaction and catalog capability are supplied by a separately
authorized caller; the mock execution role has no vote read or write grant.

The PostgreSQL integration test exercises a persisted vote through
`computeAgentDecision`. This bounded reader does not activate a production caller or
produce votes. The M1 gateway/agent runtime's persisted mandatory-tool results and vote
producer remain open work; the caller must supply mandatory-tool status separately.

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
