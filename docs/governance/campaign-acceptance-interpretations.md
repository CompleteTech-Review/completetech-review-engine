# Campaign acceptance interpretations

Refs #1160, #419, #877, #441 and #236.

This record makes three scope decisions explicit under the repository owner's
delegation to finish the campaign and the committed
[replacement engineering contract](../spec/replacement-contract-v1.md).
That contract authorizes identified component derivations when the original
sources are unavailable. The decisions below document existing behavior; they
do not change a runtime policy, approve an ADR, select a vendor or relax a
security requirement.

## Original-source boundary and disposition

On 24 December 2026 the owner approved recording the recreations as supplemental
working documentation in the [source register](03-register.md#supplemental-working-sources).
The replacement engineering contract remains in force. The
[recreated specification](../spec/product-spec-v1.2-reconstructed.md) and
[Unified figures](../figures/README.md) record the requirements, sources,
inferred mappings and change controls. The original files remain unavailable.
Their import, provenance and comparison in a reviewed pull request remain open
under #236. The recreation leaves the existing authority order and the earlier
issue dispositions below intact.

The original issue wording and approved planning manifest remain unchanged as
historical evidence. For the current engineering contract, the three literal
original-section conformance criteria below are superseded by the explicit
component mappings. After independent review, protected integration and green
main, close #419, #877 and #441 as **superseded / not planned under the original
wording**, rather than asserting that their unavailable-source criteria were
completed. Record the bounded implementation evidence in each closure comment.
This is an explicit scope decision, not a claim to have imported or verified the
original specification.

A recovered original must be compared through a later PR. Any discovered behavior
difference remains new work, and a customer-visible policy or architecture change
must follow the ADR process. This record does not amend the source register,
approved planning manifest or an accepted ADR.

## #419 — manifest schema and examples

Trace: `CTR-E12-F01-T01`; the issue's requirement links remain authoritative.

Original criteria retained for audit:

- “Schema covers every §6A manifest field plus the interview rubric”
- “Published with examples”

The [manifest component contract](../architecture/agent-manifest-contract.md)
replaces the unverifiable completeness claim with a complete mapping of the
current V1 schema's fields to committed requirements, the task outcome or an
identified engineering derivation. Acceptance of that bounded contract requires:

- every current property is represented in the mapping;
- the runtime validator and published draft-2020-12 schema agree;
- both published illustrative examples validate without omitting required fields;
- strict rejection, schema drift and inventory-conformance tests remain intact.

The schema is useful without an invented original field inventory. This decision
does not provide thirty production specialist definitions, resolve executable
references, execute fusion or satisfy the full catalog and runtime parents.
Those capabilities retain their own open issues and evidence requirements.

## #877 — failure-mode policy and tests

Trace: `CTR-E13-F06-T03`; CTR-REQ-017 and CTR-REQ-030.

Original criteria retained for audit:

- “Matches the §15 rules”
- “Covered by tests”

The [failure-mode component contract](../architecture/failure-modes.md)
records the existing deterministic decision, workflow-state and state-to-check
mappings and their offline publisher use. The bounded acceptance is the documented
mapping plus its named tests:

- required failed, missing, skipped or unexplained non-approved work remains
  non-passing under every requested mode;
- optional relaxation cannot remove a substantive blocking finding, dispute or
  explicit human-review requirement;
- defaults remain conservative, requested and effective modes remain distinguishable,
  and the publisher retains truthful state and required-work information;
- default COMMENT behavior remains separate from permission to publish approvals.

The existing `fail_open` and `fail_closed_for_mandatory` policies resolve
identically for required-work safety. Recording that fact introduces no new
customer-visible distinction. Authorized overrides and their audit records,
general durable DAG execution/recovery, live GitHub publication and integrated
parent outcomes remain separate work. This mapping does not grant approval capability; ADR0003 governs that separate decision.

## #441 — workflow document schema and examples

Trace: `CTR-E13-F02-T02`; CTR-REQ-004 and CTR-REQ-045.

Original criteria retained for audit:

- “Schema covers every §14 node type”
- “Published with examples”

The [workflow document component contract](../architecture/workflow-document.md)
replaces the unverifiable original-section completeness claim with the existing
versioned contract derived from the fourteen kinds retained in migration 0018:
`trigger`, `routing`, `shared_scanner`, `specialist_agent`, `model_turn`,
`context_transform`, `parallel_branch`, `consensus`, `arbitrator`, `budget`,
`human`, `publisher`, `re_review` and `finish`. Acceptance requires:

- the runtime V1 validator, [published JSON Schema](../schemas/workflow-document-v1.schema.json)
  and [complete example](../examples/workflow-document-v1.json) to agree;
- every retained kind to be exercised by the example and conformance tests;
- strict field, bound, reference, acyclicity, connected-completion and
  continued-context rejection tests to remain intact.

JSON and YAML share the data contract. Safe YAML loading remains a caller
responsibility; the parser accepts already parsed data. The generated JSON
Schema checks structure, while the runtime validator also checks graph
relationships. Neither representation authorizes execution.

This disposition covers schema publication and validation only. It does not
connect parsing to storage writes or establish interpreter scheduling, model
reference resolution, tenant authorization, budget enforcement, recovery or
publication semantics. Those capabilities remain separate implementation work.
Original-source import and comparison remain open under #236. Closing the
superseded original wording must not assert recovery or verification of §14.

## Evidence and review limits

Component documents link exact implementation and test paths. Passing pure or
mock tests establishes only those bounded behaviors. No source-import,
production, live-provider or external-publication evidence is inferred.
All final-head review, CI and post-merge gates in the Definition of Done still
apply. If a review identifies a mismatch between the documented mapping and
the code, correct the mapping or implementation before adopting this record.
