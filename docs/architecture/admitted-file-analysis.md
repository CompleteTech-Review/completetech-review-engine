# File selection and scoring at snapshot admission

<!-- ctr-key: CTR-E07-F04-T04 -->
<!-- ctr-key: CTR-E07-F04-T02 -->

For #349 and #773, the worker's local fixture `admitAndPlanReview` operation joins
[snapshot admission](../operations/snapshot-admission.md), base Git attribute
capture, [file selection](review-file-selection.md), [risk scoring](diff-risk.md)
and the deterministic routing floor. It returns a review plan. It does not
execute agents, record a model routing proposal or grant publication authority.

## Trusted inputs

Use the internal admission service with a disposable tenant database and
an authorized admitted capture reader for the same schema. The caller owns
the reader and closes it. Supply an absolute path to the trusted immutable
Git object cache containing the admitted base commit, a pinned policy, and
trusted routing facts. None are PR request parameters. The server must
authenticate the repository and pull request, authorize access and resolve
the correct policy digest, mandatory and floor agents, scoring rubric and
sensitivity. A digest alone cannot establish that authority.

The risk band, conditions, labels and verified bot or trigger identity come
from the caller. No weight or threshold is implicit. The numeric score does
not authorize a trigger or relax a requirement. These are replacement
engineering boundaries under [the existing contract](../spec/replacement-contract-v1.md).
A production scoring rubric and sensitivity source still need approval.

## Evidence and use

Admission records the full capture and area classification. The analysis
rechecks the admitted identifiers, snapshot bytes and base, verifies the
isolated Git attribute receipt and reads the admission again before storage.
The score uses all paths (including previous names) and counts each file's
additions and deletions once. The immutable row records the exact score,
rubric, normalized inputs and affected areas, selection and exclusion reasons,
policy digest, Git version and hashes of the snapshot and attribute receipt.
It contains paths and must be protected as tenant data. It does not copy
file bodies, the object directory or the raw attribute stream.

Every required task receives the full routing path set and the admitted
snapshot and head identifiers. A generated or vendored lockfile still adds
SupplyShield (agent 21). A previous lockfile name also counts. Use only
`optionalPaths` to narrow optional content. Empty optional work cannot make
the review pass. Keep the plan inside the trusted process and validate
authority again before any later effects.

The immutable key covers tenant and run. A replay recomputes the inputs
and result. Changed inputs, a changed Git version, revoked access or a
different result fail closed. The object cache can move if its identity
and the Git result remain the same. Admission and analysis commit separately.
A failure after either commit returns no plan. Retry with unchanged inputs.
Routing facts are evaluated afresh and are not frozen by this analysis row. The
existing `route` operation and the opt-in `routeAdditive` operation build the same
routing-floor input from the verified selection and trusted facts. The additive
operation snapshots its proposal, eligible agent keys and minimum depth before
capture begins, then returns the original analysis with the router's selected
agents, depth and justification. The proposal can add eligible agents or raise
depth only; absent or malformed proposals retain the floor and minimum depth.
Restricted dependency bots retain their restricted floor and cannot add agents
or raise depth. This offline result does not authorize agent execution, persist a
routing decision or invoke a model.

## Verification and rollback

The worker integration suite uses a synthetic bare Git repository, synthetic
acquisition, restricted PostgreSQL roles, a renamed vendored lockfile and a
generated path with a mandatory condition. The database suite exercises
replay, tampering, isolation, retention and conflicting evidence. It does not
access a customer repository or deploy a worker.

Migration 0067 enforces tenant RLS and blocks modification and truncation.
Only the disposable fixture receives SELECT and INSERT. The fixed service
and CLI do not expose this operation. The fixture opens the writer with
`openFileAnalysisFixtureDatabase` using the disposable PostgreSQL supervisor's
Unix socket, generated schema and fixture role. The factory checks the target
and test environment before binding the frozen pool. Admission checks the
actual pool against its configuration before capture. The store also checks
the binding directly. Ordinary injected pools, loopback TCP, remote targets
and production mode are rejected. These guards assume a trusted local fixture
supervisor and private temporary directory. Never grant a deployed role access
or import customer data. The fixture closes both pools and removes its whole
database after the test. The owner-only inverse refuses retained rows.

Customer activation is blocked on [ADR 0013](../adr/0013-history-table-retention-and-purge.md)
and #986. Include the new rows in the operational retention inventory and
cross-tier dependency checks. There is no supported per-tenant deletion path
yet. A verified hold check, encrypted archive read-back, independent audit
receipt and reviewed purge path must precede customer use. Retain the
immutable guards for all ordinary runtime roles.
