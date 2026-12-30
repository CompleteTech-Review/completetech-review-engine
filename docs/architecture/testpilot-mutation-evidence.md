# TestPilot Stryker mutation evidence

This offline adapter accepts already normalized Stryker mutant outcomes and
projects eligible, separately confirmed test evidence through
`evaluateTestPilotCi`. The caller must establish trusted installation,
repository and head scope and provide a complete normalized run before an absence
claim is possible. An untrusted scope is rejected; an incomplete run remains
unknown and cannot promote a finding.

Mutant identity is the supplied mutation ID. Duplicate IDs, unknown mutant
references, unknown finding references, duplicate associations and duplicate test
IDs are rejected. Source location is retained only as bounded input context; the
adapter does not return locations or source text. Equal locations do not merge
mutants or establish identity. The adapter does not execute mutations, ingest
uploads or add an upload format.

The five Stryker statuses remain distinct: survived, killed, no coverage, timeout
and execution error. These statuses are contextual outcomes. A survivor by itself
does not prove a finding was reproduced. Promotion requires a separate test record
marked confirmed, failed, bound to the same head, and associated to a finding that
has an explicit mutant-ID association. Passing and skipped controls do not promote.
The association is supplied by the trusted caller; matching source locations do
not create it.

Cards and summaries state incomplete runs, absent evidence and missing independent
association. The projection is an offline boundary only: producer authentication,
trusted collection, correlation correctness, current-head revalidation, policy
integration and rendering in the live review remain with the relevant integrators.
