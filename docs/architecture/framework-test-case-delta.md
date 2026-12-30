# FrontendForge framework test case deltas

`compareFrameworkTestCaseDeltas` compares caller supplied, already normalized JUnit
snapshots for two CI revisions. Each report carries trusted project, framework and
suite attribution. A case identity includes those values plus the normalized file,
class and case name, so a moved file is represented as a removal and an addition.
Jest and Vitest runs remain separate even when their case labels match.

The result distinguishes regressions (a previously passing case now fails),
persistent failures, skips, removals, new failures without a baseline, and corrected
failures. Repeated reports for a retry are combined only when they share the full
identity and agree on outcome class. Conflicting outcomes and duplicate identities
inside one report are returned as ambiguous. Results are sorted by the serialized
identity for deterministic output.

Both snapshots must declare completeness before the comparison interprets presence
or absence. The caller can also list incomplete suites as
`project/framework/suite`; those suites do not produce comparisons. A mixed head
provenance attestation suppresses classifications for that snapshot. These flags
are caller attestations: this offline helper does not authenticate CI runs, fetch
reports, or establish revision ancestry.

Every returned delta records the existing `test_reproduced` evidence level, but
does not associate the delta with a finding. Finding promotion still requires the
independent finding links accepted by the FrontendForge CI evidence evaluator; a
matching name, path, framework, suite or failure alone cannot grant evidence.
Inputs are bounded, and the helper has no external execution or package barrel
integration.
