# Dashboard pre-run estimate preview

The queued review example at `/dashboard-preview/review/queued` demonstrates how a
pre-run estimate can be presented. Its file addition and deletion counts, depth
factor, head identifier, calculated quote, and automatic changed-line limit are
synthetic fixture values. The quote is recomputed with the core snapshot calculation
and checked against the fixture quote before rendering. Both values must bind to the
same current head, including the caller-supplied illustrative automatic limit; stale
bindings or inconsistent arithmetic render an unavailable state.

The example uses the core large pull request policy with no explicit trigger to show
when a full review needs an explicit trigger. It does not run review steps, read
completed findings, load actual costs, access GitHub, or define a production automatic
limit. The illustrative limit and fixture boundary are not product defaults. The
owner must approve the production boundary, including the source and authority for
the limit and head-bound snapshot, before a production caller is added.
