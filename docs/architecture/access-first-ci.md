# AccessFirst CI evidence evaluation

Issue #500 names axe-core, Pa11y and Playwright keyboard and focus tests. The
existing AccessFirst manifest declares them at tier 1. Shared evidence storage,
JUnit and check annotation normalizers exist, but none establishes an
AccessFirst observation-to-finding match or connects this evaluation to the
review card and summary.

`evaluateAccessFirstCi` is a pure offline component for an already authenticated
and normalized snapshot. A trusted integration must verify execution and the
installation, repository and immutable head for each observation, and establish
that its rule and target identify the same accessibility problem. It must not
accept report-provided source, tier or binding as proof. A failed observation
with exactly equal nonempty rule and target may raise the finding to
`test_reproduced` or `runtime_verified` according to the verified source; a
passing or unmatched observation cannot. Existing finding levels are retained,
so callers must also validate the original finding's provenance. Mismatched
scopes reject the whole evaluation. There are at most 2,000 observations.

The returned card and summary strings distinguish no supplied CI evidence from
no matching evidence. They describe the supplied snapshot, not a claim that all
customer CI sources were searched. The helper does not fetch, normalize, persist,
render, or authenticate evidence. No producer-specific axe, Pa11y or Playwright
adapter, companion Action connection, alert discovery or card/summary wiring is
provided by this component. Those integrations must establish source authority,
semantic identity, snapshot completeness and end-to-end head binding before
using the helper for policy or presentation; live verification requires the
integration owners and a configured GitHub environment.
