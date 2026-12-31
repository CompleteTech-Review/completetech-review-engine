# Gherkin background inheritance loss

`detectGherkinBackgroundInheritanceLoss` compares caller-parsed before and after
feature snapshots. A scenario is retained only when the caller supplies the same
stable scenario ID at the same feature path in both snapshots. Scenario names do
not establish correspondence. The caller supplies explicit step IDs and source
lines for feature and rule backgrounds, explicit scenario-to-rule membership,
and normalized requirement references.

For each retained scenario, the helper returns the before and after ordered
effective setup (feature background followed by that Rule's background) and a
change flag. It matches explicit step IDs with multiplicity when identifying lost
previous Rule setup, so repeated setup steps remain separate occurrences. A
previous Rule step occurrence is reported as lost when no unmatched occurrence
with the same identity remains in the new effective setup, after the before
scenario's feature-level background occurrences have been reserved. A matching
feature background occurrence therefore still provides the setup after a Rule
move. The result reports source locations and step identities, never step bodies.
Requirement references from the after scenario are correlated through the shared
authorized link helper; same-named scenarios with different stable IDs retain
their own links.

The result is inconclusive with no reported losses when either snapshot parsing or
stable scenario correspondence is incomplete. Malformed memberships, duplicate
feature paths or scenario IDs, invalid locations, and inputs above 10,000 records
are rejected. Results are sorted by feature path, after-scenario line, and stable
scenario ID. Correlation keeps the existing `model_inferred` ceiling and does not
claim that a scenario ran or passed.

This package-local helper does not parse Gherkin, authenticate scenario IDs,
validate that caller-supplied step identities represent equivalent behavior, fetch
or authorize GitHub links, or bind snapshots to revisions. The caller must
establish those facts and set completeness flags honestly. The evidence proves
only that a previous Rule setup occurrence has no unmatched occurrence with the
same supplied normalized identity in the supplied effective setup, after
before-scenario feature-level background occurrences have been reserved;
semantic equivalence of differently identified steps remains outside this
comparison.
