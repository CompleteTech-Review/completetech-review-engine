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

The regression cases in `packages/db/test/migrations.test.ts` pin this decision:

- a vote linked to an invocation from another review run is rejected;
- a vote linked to an invocation whose `review_run_id` is null is rejected;
- a vote linked to a same-run invocation produced under a different agent manifest is
  accepted.

The parent-side regression cases in `packages/db/test/normalized-findings.pg.test.ts`
also verify:

- an invocation linked to a retained vote cannot be deleted or moved to another or a
  null review run while that vote remains.

The same migration test identifies the owning-manifest mismatch explicitly and rejects
the finding when its claimed manifest does not own its run agent.

## Pipeline status

The observed mock path persists findings and evidence through the normalized finding
store. `apps/worker/test/support/observed-mock-owned.mjs` checks those rows and asserts
that the path creates zero votes; it also exercises retry and rollback. The mock role
has no vote write grant. This is partial pipeline coverage, not an M1 model vote writer.
The M1 runtime must produce and persist actual votes before the full pipeline criterion
is met.

## Decision input correspondence

Migration 0011 and the core `ModelVoteSchema` describe different boundaries. A
persisted row's `finding_id` corresponds to `findingId`. Its `vote`,
`severity`, `confidence` and `rationale` retain their names, while
`evidence_level` corresponds to `evidenceLevel`. The database requires these
assessment fields, while core accepts omission of severity, evidence level,
confidence and rationale for existing callers.

Core requires a nonempty `agentId`. The reader from `openDecisionVoteReader` validates a trusted catalog
record and uses its validated key. The same query checks the tenant, run, specialist
assignment and head alongside the local catalog ID, key, version and checksum.
The reader needs only those four catalog columns. A valid document from a different
catalog cannot substitute a different checksum under the same ID.
The function returns the mapped vote alongside its
row identity, tenant, run, agent, manifest, invocation, idempotency key, details and
creation time. The persisted finding UUID is the decision finding ID; callers must
use that same ID for their decision findings. A missing or mismatched binding fails
closed. The reader owns a checked transaction with a [dedicated read-only
login](tenant-database.md). The caller must authorize the binding and provide
the trusted catalog loader. The mock execution role has no vote read or write grant.

The PostgreSQL integration test exercises a persisted vote through
`computeAgentDecision`. This bounded reader does not activate a production caller or
produce votes. The M1 gateway/agent runtime's persisted mandatory-tool results and vote
producer remain open work; the caller must supply mandatory-tool status separately.

## Runtime handoff still needed

The existing decision-path test is
[`normalized-findings.pg.test.ts`](../../packages/db/test/normalized-findings.pg.test.ts):
it inserts a vote, reads it with the bound reader and checks the decision's
per-finding summary. It also checks mismatched bindings and an empty authorized
vote set. This establishes the row mapping and bounded integration, not a live
runtime handoff.

Migration 0054 defines `tool_executions`, scoped to a tenant, run and head, but
its terminal statuses are `completed` and `failed`. It does not record whether a
tool is mandatory or whether a completed execution passed the policy's check.
There is no runtime reader or producer for these rows in the current tree. The
decision contract instead needs a required-tool roster and `passed`, `failed`,
`missing` or `skipped` for each tool. Treating `completed` as `passed`, or an
empty result set as proof that no tools were required, would invent facts.

The M1 runtime owners must supply the producer and an authorized, run-bound
handoff of actual tool outcomes and votes to the decision caller, including how
required tools and absent results are determined. Database operators must
provision the restricted vote-reader role for production. An integration test
of that real path remains necessary once those pieces exist; the fixture test
above does not prove execution or production grants.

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
to tenant RESTRICT edge directly, separately from the ledger append-only guard. That
case also deletes an empty control tenant in `packages/db/test/migrations.test.ts`.

[ADR 0013](../adr/0013-history-table-retention-and-purge.md) defines the engineering
retention and archive-before-purge contract. Its purge implementation, restricted role,
archive and hold mechanisms remain separate work under #986; owner and legal
confirmation of applicable retention floors is required before production activation.
