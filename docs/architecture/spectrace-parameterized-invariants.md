# SpecTrace parameterized invariants

`evaluateSpecTraceParameterizedInvariant` evaluates one business invariant
against an independently supplied roster of expected JUnit cases. Each roster
entry binds a stable case ID and the invariant ID to the exact normalized JUnit
`classname` and `name` pair. Both fields are compared as supplied by the
normalizer; display-name syntax is never parsed, and similarly named cases in
different classes remain distinct. A roster cannot contain duplicate case IDs
or duplicate identities, and every entry must name the evaluated invariant.

The caller supplies already normalized reports and a review scope containing the
tenant, installation, repository and full head SHA. Report scopes and finding
head are checked by the shared `evaluateSpecTraceCi` rules. The returned scope,
sorted report tool names, case roster results and bounded explanation describe
the source and current review scope. A single uniquely observed failed case can
raise the finding to `test_reproduced` only for Tier 1 or Tier 2 evidence. A
passing, skipped or errored case cannot promote it. Missing cases are never
treated as passing. Repeated identical observations are `duplicate`; repeated
observations with different statuses are `contradictory`. Neither can promote.

The explanation reports whole-roster execution coverage, missing cases and
cases that were skipped, errored, duplicated or contradictory. A complete empty
snapshot says no CI evidence is available; an incomplete snapshot says it is
incomplete. Counts and the explanation are bounded by the roster size and the
returned text is capped at 500 characters.

This is an offline evaluator. It does not authenticate or discover CI sources,
verify customer execution, establish that the supplied roster is authoritative,
or prove that the snapshot is complete. The caller must authorize the roster,
bind reports to the current head and mark completeness only after reading every
relevant source. It does not parse parameter syntax or run test tools. Live
upload binding and presentation remain outside this component.
