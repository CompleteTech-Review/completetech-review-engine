# SpecTrace artifact links

`evaluateSpecTraceCiWithArtifacts` adapts stable artifact identities to the
existing offline SpecTrace CI evaluator. Its caller supplies one authorized
inventory snapshot whose artifact IDs are unique, scoped to the tenant,
installation, repository and reviewed full head SHA. Normalized report copies
are supplied separately and carry artifact IDs; equivalent independently
deserialized copies collapse to one report identity, while conflicting copies
are rejected. The caller separately verifies links from artifact ID and
report-local case index to invariant ID. The adapter resolves those links once,
then delegates the resolved reports and links to `evaluateSpecTraceCi`.

An unknown artifact, duplicate inventory ID, or more than one link for the same
artifact and case index is rejected. Separate report objects remain tied to their
own artifact IDs, even when they contain cases with identical names. Test names
and report contents never establish identity or invariant mapping. A linked case
promotes a finding only when the case failed in a Tier 1 or Tier 2 report; stronger
existing evidence levels remain unchanged. Complete empty snapshots continue to
say that no CI evidence is available, while incomplete snapshots say they are
incomplete.

This adapter assumes that inventory authorization, report normalization and
link verification have already succeeded. It does not authenticate uploads,
prove customer execution, confirm that the inventory covers every current CI
source, or persist artifacts. The companion Action, alert/check-run integration,
trusted mapping source and live SpecTrace presentation remain open work.
