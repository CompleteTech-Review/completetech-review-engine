# Queued quote surface parity

`fixtures/review/queued-quote-surface-parity-v1.json` contains independently
specified inputs and expected presentation strings used by separate `@ctr/review`
and `@ctr/web` tests. The review test captures the initial create request from a
local writer. The web test renders `ReviewQuote` to static HTML. Both compare the
same title, formula version, changed-line count, unit total, and automatic size
guidance across zero changes, deletion-only changes, the exact line limit, one
line beyond it, and equal unit totals reached with different diff depths.

Both surfaces reject a quote whose supplied unit total does not match formula v1.
The queued writer test also confirms rejection happens before its create method is
called. These checks do not change pricing, network access, execution gates, or
the source of quote authorization.
