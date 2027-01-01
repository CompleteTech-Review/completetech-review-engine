# Offline browser support table drift

`compareBrowserSupportTables` runs the same caller-normalized feature uses and exact,
already-resolved browser/version targets through `checkBrowserSupport` against two
caller-supplied table snapshots. Output rows retain the feature, source repository,
revision, path and line, exact target, each side's status, reason and flags, plus a
stable change kind. Identical diagnostics are `unchanged`; supported entries that
become unsupported or partial are called out directly. A supported entry with flags
is reported by the checker as partial with reason `support-flags`, which distinguishes
a newly flagged entry from an absent record (`missing-entry`).

Table order does not affect results. Browser and version strings remain exact opaque
labels, so equal version text for different browsers is compared independently. A
missing table or table revision is represented by the checker's unknown diagnostic;
missing records on either side keep the `missing-entry` reason. Every use/target pair
is retained, including unchanged and unknown results, and usage locations are copied
from the same input on both sides.

The helper delegates input bounds and normalized-input validation to
`checkBrowserSupport`: at most 1,000 usages, targets and entries, and at most 10,000
diagnostics. It does not resolve Browserslist queries, fetch support data, infer source
usage, or verify table authenticity or freshness. Callers must supply unchanged inputs
and trustworthy table snapshots and revision labels. Provenance has a `static_tool`
evidence ceiling; the result is internal and makes no execution, shared export, or CI
claim. Fixtures are synthetic and demonstrate only this offline comparison contract.
