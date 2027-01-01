# Gherkin contradictory preconditions

`analyzeGherkinContradictoryPreconditions` is an internal offline evidence helper
for caller-expanded Gherkin scenario rows. It reports a newly present conflict
when a feature or Rule Background requires one explicit value for a declared
single-valued fact and the scenario requires a different value for that same
fact. Equal repeated values and assignments to different facts are accepted.

## Input and evidence

Callers provide before and after snapshots of expanded scenarios or Examples
rows. Each row has a stable ID, source line, substitutions, and explicit
assignments. Assignments identify their feature Background, Rule Background, or
scenario scope, source line, normalized fact, normalized value, and requirement
references. Placeholders such as `<account>` are replaced only from that row's
explicit substitution map. If a placeholder is absent, that assignment is
omitted from evidence. Conflicts are sorted by path, row location and identity,
fact, and assignment locations. Requirement links from the row and both
assignments are deduplicated and sorted by kind and identifier.

Only conflicts absent from the before snapshot are returned. Correspondence uses
the caller's stable row ID within the supplied feature path. Incomplete parsing
or correspondence yields an inconclusive result with no conflicts. Feature and
Rule Background assignments both count as inherited; a scenario assignment is
the local declaration.

## Bounds and limits

The helper accepts at most 10,000 rows and 10,000 combined assignment and
reference records, with bounded text and source locations. It does not parse
Gherkin, expand outlines, infer facts or values from prose, decide whether a fact
is truly single-valued, interpret ordered setup transitions, authenticate stable
IDs or requirement links, or bind snapshots to revisions. Callers must establish
those properties and provide truthful completeness flags. Evidence shows only
that supplied explicit normalized assignments disagree within one conjunction;
it does not prove runtime impossibility, test execution, or acceptance-criteria
completion. Requirement associations remain subject to the shared trace system's
`model_inferred` ceiling.
