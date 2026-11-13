# Connector terms enablement guard

Refs #325 (`CTR-E06-F05-T01`), CTR-REQ-031 and CTR-REQ-047.

`@ctr/review` exports `checkConnectorTermsForEnablement`, a source-level
preflight used during admission by the [versioned model registry](model-registry.md).
The current API has no subscription connector-enable endpoint. This helper does
not itself enable a connector, authorize an actor, or assert that a provider permits
subscription use. #325 remains open for authenticated subscription enablement and
its deployment acceptance.

## Input and trust boundary

An authenticated, authorized server supplies `tenantId` and `connectorId`; request
validation rejects additional fields. Provider identity, sourcing mode, terms
version and configuration revision are loaded through `readConnector`. The caller
cannot declare a subscription connector to be BYOK or supply its own approval.

For subscription sourcing, `readTermsReview` must read the current authoritative
record, including rejection and revocation, for the exact tenant, connector,
provider, configuration revision and terms version. Its data source must be controlled by the terms-review
process, not editable through ordinary connector configuration. A record includes
its ID, revision, reviewer identity, decision, reviewed configuration revision, review time and expiry. There are no
real approval records in this change. Creating records and deciding legal
permission are separate work (#326).

The guard permits a subscription only for an approved, matching record at a
trusted clock instant in the half-open interval `[reviewedAt, expiresAt)`.
Review timestamps accept whole seconds or one to three fractional-second digits,
with UTC or numeric offsets. Higher precision is rejected before parsing because
the trusted clock and comparisons use milliseconds; it is never truncated into
an earlier approval or expiry boundary.
Malformed and missing records, scope mismatches, revoked/rejected decisions,
future approvals, expiry and store failures all deny enablement. Returned errors
are fixed codes and never include store error messages. Managed, BYOK and
self-hosted classifications do not need subscription evidence from this guard;
their separate authorization and provider-policy requirements still apply.

## Integration obligations

An allowed result is an immutable preflight snapshot, not a durable permission.
It carries configuration and review revisions and the checked instant. A future
writer must check those revisions and current expiry atomically when enabling a
connector; a stale preflight must be retried, never persisted as permission.
Source records and clock must be trusted server dependencies. The tenant in the
request must come from authenticated authorization context, not an arbitrary body.

The registry invocation runtime calls this preflight during admission and its
adapter authorization callback reads current eligibility again before network
requests. Managed API classification remains distinct from subscription sourcing:
the registry additionally requires owner-controlled activation evidence matching
the trusted adapter's exact contract version and hash. Ordinary registry mutation
credentials cannot create that evidence. The operator supports the explicitly
marked local mock and an explicitly configured managed Anthropic path. No actual
activation reviews or provider credentials are supplied by these changes; source
composition does not demonstrate live provider or subscription deployment
acceptance. Registry persistence and its destructive
rollback boundary are documented with the registry migration, separately from
this pure helper.

## Contract provenance

These fields and expiry/revision semantics are a new engineering contract derived
from the recorded-review requirement. They are not quotations or recovered
content from unavailable Product Spec v1.2 §§9/10/26. Tests use fabricated provider
names and synthetic records to prove guard behavior only.
