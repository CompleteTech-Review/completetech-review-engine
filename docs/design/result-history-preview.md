# Result history preview

The static `/dashboard-preview/review` fixture presents projected result history
using the local view shape of `result-history-reader.ts`. Each row retains the
projected specialist, head, outcome and current or stale flag. The supplied
provisional conclusion is shown separately; the component does not combine rows
or recalculate a verdict.

Fixture assumptions: `abc1234` represents the current head from the adjacent
review summary and `def5678` represents an older head. These short labels are
illustrative display values for the preview, not valid hashes to submit to the
reader. The stale security pass and incomplete current quality result show that
an older success can coexist with incomplete current work. Rendering tests also
cover a stale blocker beside a clear current result, empty available history,
and partial inventory that makes history unavailable.

The preview performs no request and grants no access. An unavailable read is
stated explicitly, and empty history is distinct from unavailable history. The
fixture does not establish authenticated scope, current-head freshness, complete
durable inventory or a publishable review decision.
