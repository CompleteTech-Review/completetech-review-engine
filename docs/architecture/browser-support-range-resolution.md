# Browser support range resolution

`@ctr/evidence` has an internal `resolveBrowserSupportRanges` helper that bridges
already-resolved numeric browser targets to normalized caniuse-lite-style version
range rows before calling `checkBrowserSupport`. It neither fetches compatibility
data nor evaluates Browserslist queries.

Supported table keys under the same exact, case-sensitive canonical `browser`
identity are:

- Explicit numeric dotted versions (for example `15.2`, `10`, `1.10.0`).
- Inclusive numeric ranges separated by `-` (for example `15.2-15.4`, `1.9-1.10`).

Version components are compared numerically rather than lexicographically, so
minor version `9` precedes minor version `10` (for example `16.9` vs `16.10` and
`1.9-1.10`). Missing trailing components are treated as `0` for equality and range
checks. Inverted numeric ranges (such as `15.4-15.2`) are rejected as invalid input.

Non-numeric preview labels (such as `TP` or `15.2-beta`) are never matched
numerically and yield `unknown` (`missing-entry`) rather than being approximated
to a nearby row. Uncovered numeric versions also remain `unknown` (`missing-entry`);
no nearest-row approximation is performed. Overlapping ranges that agree on
support status and canonical flags collapse to a single normalized entry, while
overlapping ranges that disagree emit conflicting entries so `checkBrowserSupport`
reports `unknown` with reason `conflicting-entries`. Source flags and table
revision are preserved, and flagged `supported` rows are reported as `partial`
with reason `support-flags`.

Inputs follow the same bounds as `checkBrowserSupport`: at most 1,000 usages,
1,000 targets, 1,000 table entries, 10,000 usage/target diagnostic pairs, and
32 flags per entry. Diagnostics stay tied to each feature usage location and
carry `static_tool` provenance with the validator version, check version, and
table revision. This helper is not exported from the package entry point and
does not establish that browser tests or drills ran.
