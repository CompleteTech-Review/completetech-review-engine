# Ordered CSS fallback declarations

`compareBrowserPrefixDeclarationOrder` compares two ordered snapshots of one
equal-precedence block for one normalized `property`. The caller supplies the
intended `(feature, syntax)` pair, complete `before` and `after` arrays, exact
browser/version targets and an offline support table. Each declaration has a
property, a variant pair and a source location. Array position determines order.
The caller groups equivalent property spellings and assigns syntax identifiers.
The helper infers no preference from a prefix.

For example, consider two declarations of `display` with the same feature
`css.flex`. The caller intends `flex` and reverses the order from
`-webkit-flex`, `flex` to `flex`, `-webkit-flex`. Synthetic targets give these
results with an unchanged set of features.

| Explicitly supported syntaxes          | Before         | After          | Change          |
| -------------------------------------- | -------------- | -------------- | --------------- |
| Both                                   | `flex`         | `-webkit-flex` | `new-loss`      |
| Only `flex`                            | `flex`         | `flex`         | `no-new-loss`   |
| Only `-webkit-flex`                    | `-webkit-flex` | `-webkit-flex` | `no-new-loss`   |
| `flex` supported, prefix entry missing | `flex`         | uncertain      | `indeterminate` |

## Selection and diagnostics

Each [support table](browser-support-check.md) entry also carries a `syntax`.
The helper assigns each exact feature/syntax pair a temporary identifier for
`checkBrowserSupport`. Comparisons are case-sensitive and versions are opaque.
Duplicate exact targets produce one result, sorted by browser then version in
code-unit order. Diagnostics retain every matching occurrence in input order,
including duplicates, with its zero-based index in the original block, source,
support status, reason and flags. Other properties are validated and ignored.

Read matching declarations backwards. Skip explicitly unsupported rows. The
first supported row wins unless a later row has partial or unknown support.
Such a row makes selection uncertain and leaves the winner null. This includes
flagged support, conflicting entries and missing data. A later supported row
supersedes earlier uncertainty. Missing targets produce a null target. An
optional `expectedTableRevision` mismatch makes support unknown.

A `new-loss` requires a definite intended winner before and a definite
alternative after. Other definite winner pairs yield `no-new-loss`. An uncertain
side makes the comparison `indeterminate`. Otherwise, a side with no matching
declaration (`absent`) or only rejected declarations (`unsupported`) gives
`no-winner`. These outcomes describe supplied blocks and do not establish
why they changed.

## Bounds and scope

The combined snapshots, targets and table each allow up to 1,000 entries.
The combined declaration count times the raw target count (at least one)
cannot exceed 10,000. These limits apply before filtering and deduplication.
The shared checker enforces source, target, table and flag limits. Identifiers
allow 128 characters, with a leading hyphen also allowed for syntax. Malformed
inputs throw `invalid normalized input`.

This internal helper caps evidence at `static_tool`. It does no CSS parsing,
cross-block cascade analysis, browser execution, data download or sandbox
integration. Callers must bind the complete block and sources to trusted
snapshots, ensure equal precedence, resolve targets and authenticate the table
and revision. Runtime owners retain responsibility for pinned Tier 0 tools
and end-to-end validation.
