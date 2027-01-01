# Conflicting promtool alert expectations

`findPromtoolAlertCaseConflicts` compares normalized expectations before execution.
The internal helper reads no files, parses no YAML, and runs neither Prometheus
nor promtool. A conflict means the supplied expectations disagree. An empty list
means no conflict was found among comparable inputs. Neither result establishes
a test outcome, coverage, or production alert behavior. The evidence ceiling is
`static_tool`.

## Input contract

The caller must pin `ruleInventoryId` to one authorized revision and exact rule
inventory, identify each scenario uniquely within its test file (even when
display names repeat), and resolve rule ownership and final labels. The helper
cannot authenticate these choices or establish inventory completeness.

Each entry in `cases` identifies the inventory, full rule file, test file,
scenario ID, evaluation time in nonnegative integer milliseconds, group and
alert. The `PromtoolRuleLocation` points into the test file. Omit `expectation`
when the scenario makes no assertion. These rows contribute to `omittedCount`
only. For an explicit expectation with unresolved group identity, omit `group`.
The helper increments `unresolvedGroupCount` and excludes that row from both
comparisons. An unknown group never matches another unknown group.

## Comparisons

- Within one alert scope, an explicit `no_alert` contradicts any `firing`
  expectation, including one with an empty label map. The diagnostic identifies
  the first source location on each side. Several firing instances still yield
  one absence conflict.
- Supply one firing row per instance with its full `finalLabels`. Equality
  requires exactly the same keys and values regardless of insertion order.
  For each annotation key on that instance, the helper reports the first
  assertion and the first one with a different value. An omitted key makes no
  assertion. An empty string is a value. Diagnostics identify the disputed key
  and labels and omit annotation values.

Both kinds can coexist. Duplicate assertions add no conflicts. Locations sort
by line then column, with an omitted column first. Diagnostics sort by serialized
scope, then absence before annotation conflicts, then by canonical label map
and annotation key. The first 1,000 are returned with `truncated` set if more
exist. Grouping avoids enumerating pairs of observations.

## Bounds

The helper validates all rows before comparing up to 20,000 cases. Paths must
be canonical and repository-relative. Lines and optional columns are positive
safe integers. Evaluation times must also be safe integers. Each label or
annotation map accepts up to 100 entries. Across both kinds of maps the limits
are 100,000 entries and 8,000,000 UTF-16 code units in keys and values. Each
string is limited to 1,024 code units. Identifiers and keys must be nonblank.
Control characters and unpaired surrogates are rejected. Invalid input raises a
generic error without including supplied text.
