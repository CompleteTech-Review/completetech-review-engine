# DataGuard migration step retry evidence

`assessMigrationStepRetryEvidence` is an offline adapter for caller-normalized
temporary migration attempts. Each attempt carries installation, repository and
head scope, explicit run, migration and step identities, attempt identity and
position, the caller-attested terminal attempt ID, outcome, finding links and an
evidence reference. Attempts are grouped by `(runId, migrationId, stepKey)`.

Every represented group must have exactly the declared attempts numbered from
one through its count. Rows in a group must agree on the count and terminal ID;
the terminal ID must identify the last numbered attempt. Input order does not
select the verdict. Only selected terminal attempts are passed to
`assessDataGuardMigrationOutcomes`, so a prior failed attempt cannot contribute
an evidence reference when a later attempt passed. A terminal reproduced failure
with an exact finding link can support `test_reproduced`; the downstream assessor
owns finding matching and evidence level assignment. Migration retry evidence
cannot establish `runtime_verified`.

This helper does not execute SQL, discover attempts omitted from the supplied
inventory, authenticate scope or terminal markers, verify outcomes, or establish
finding links. The caller must authenticate the scope and attest the complete
attempt inventory and terminal attempt before calling it. Tests use synthetic
observations only.
