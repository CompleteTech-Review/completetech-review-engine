# SpecTrace invariant replay across CI artifacts

This replay composes the existing JUnit normalizer with
`evaluateSpecTraceCiWithArtifacts` using synthetic business invariants and three
normalized report artifacts. Two reports contain the same displayed test name at
case index zero but have different outcomes. Explicit trusted links include the
artifact ID, report-local test index and invariant ID, so a change to one linked
artifact changes only that invariant's evidence level. The test also covers an
equivalent copied report, a conflicting copy, a report copy without an inventory
member, and an inventory entry scoped to a stale head.

The replay meets the offline behavior in this scope: only an explicitly linked
failed Tier 1 or Tier 2 case promotes a finding; passing and skipped cases do not;
stronger evidence remains unchanged; and card and summary availability are
asserted independently both with and without promotion. A complete snapshot with
no relevant failures still reports CI evidence available, a complete empty
snapshot reports no CI evidence, and an incomplete snapshot reports that it is
incomplete. The test demonstrates association and evaluation behavior only; it
does not add ingestion or live presentation.

## Association and completeness assumptions

The caller has already authenticated the tenant, installation, repository and
full head SHA, verified report execution and tier, and obtained trusted invariant
links. Artifact IDs are stable and unique within one authorized inventory
snapshot. Report copies associated with one ID must have identical normalized
content; conflicting copies are rejected. Test names, case indexes by themselves,
and report text do not establish artifact identity or invariant association.

The caller sets `complete` only after it has enumerated every relevant source for
the reviewed head. The adapter rejects a supplied report copy that has no
inventory entry and rejects stale scope, but it cannot establish that the
inventory itself is complete or that an omitted inventory member was discovered.
It also does not retrieve raw artifacts, execute tests, persist evidence, ingest
production data, authenticate sources, or prove customer execution. Those
integrations and the trusted mapping source remain outside this replay.
