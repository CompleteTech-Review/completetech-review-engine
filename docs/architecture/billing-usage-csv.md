# Billing usage CSV

The offline `exportBillingUsageCsv` seam accepts a trusted server context with a verified
billing-admin grant and a tenant UUID. It rejects other contexts and invalid periods
before calling the injected reader. Callers must establish the grant themselves; no
HTTP route, authentication, database reader, or shared export is supplied here.

The reader must expose a complete, stable snapshot of uniquely identified settled usage
contributions for that tenant, including all pages. Each contribution supplies its
settlement timestamp in canonical UTC milliseconds, repository and preset labels, and a
non-negative integer count of review units as a decimal string. The integration must
ensure each settled unit is represented exactly once and map settlements to repository
and preset consistently. This contract is not yet connected to the ledger; the ledger
has immutable one-per-reservation settlements, so any event-level allocation must avoid
counting a settlement more than once. The reader must maintain snapshot consistency
across pages, including concurrent settlements. The function cannot detect omitted rows
or prove the reader's completeness and authorization.

The explicit period is `[from, to)` on settlement time. All returned rows are validated,
including those outside the period. Duplicate identities, foreign tenants, invalid rows,
reader failures, malformed pagination and exceeding the 10,000-row scan bound produce
`unavailable` with no CSV bytes. Input labels and cursors are bounded to 512 UTF-16 code
units; individual units are bounded to 40 decimal digits. Group totals use arbitrary
precision integers. Groups sort by repository then preset using UTF-16 code-unit order.
The UTF-8 CSV has a header, CRLF records, quoted text fields with doubled quotes, and
an apostrophe prefix for labels starting with an apostrophe or a control character and
for formula-like text (optional whitespace followed by `=`, `+`, `@` or `-`). After CSV
unquoting, remove exactly one leading apostrophe when present to recover the original
label. Spreadsheet behavior varies by application and may change the displayed label.
Only labels and unit totals are emitted; raw payment data is not exported.

A production integration still needs an authorized caller, tenant-scoped snapshot reader,
ledger mapping and service-level validation. This seam does not verify live systems or
resolve billing policy, retention, or allocation decisions.
