# Pre-run review quote presentation

The offline `presentReviewQuote` helper formats a v1 review-unit estimate for a
check output and the dashboard `ReviewQuote` component. It recomputes the v1
formula and rejects inconsistent values and invalid size limits. It reports an
explicit trigger for a full review above the supplied automatic changed-line
limit. At the limit it reports the PR as within that limit. This is an estimate
in review units, not a monetary price. Neither renderer performs I/O, grants
permission, records a trigger or starts a run.

On main, the formula, snapshot calculation and local large-PR mode selector
already existed, as did an offline aggregate check lifecycle. They did not meet
either customer-facing criterion: the quote endpoint is unavailable, the
check client only accepts output on completion, the dashboard has no authorized
pre-run quote source, and the mode selector does not enforce a trigger at the
execution boundary. The existing large-PR policy allows summary-only processing
above the limit; its explicit decision is for a full review.

The quote and admission owners must supply an authorized quote bound to the
current immutable head and policy, connect it to both surfaces before execution,
confirm publication before execution, handle stale heads and failed publication,
and enforce an authorized, audited trigger on the execution path. The product
owner must confirm the treatment of oversized summary-only runs and approve the
preset factors and any monetary pricing. Live GitHub and dashboard delivery
remain unverified. See [formula status](review-unit-formula.md),
[large PR policy](large-pr-policy.md), and
[check lifecycle](aggregate-check-lifecycle.md).
