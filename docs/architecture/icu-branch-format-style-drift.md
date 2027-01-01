# ICU select branch format style drift

`compareIcuBranchFormatStyleDrift` reviews caller-parsed FormatJS inventories
offline. For example, a source message uses a long date in `mode=full` and a
short date in `mode=other`. If the translation exchanges the two, the message
still contains one of each. The helper reports both changed paths so a reviewer
can see where each style occurs.

## Comparison

The input follows [format style parity](icu-format-style-parity.md). Callers
supply the target locale, required message IDs, source and target observations
with 1-based locations, and completeness flags. The helper uses
[placeholder parity](formatjs-placeholder-parity.md) to validate the trees and
check message availability, syntax and argument names and kinds.

For each required ID, the whole message must retain the same count of each
combination of argument name, formatting kind (`number`, `date` or `time`),
style and skeleton. Omitted formatting means default. Explicit values are
trimmed and whitespace runs collapse to one space. Skeletons also lose an
optional leading `::`. Unavailable metadata makes comparison inconclusive.

Following [branch argument placement](icu-branch-arguments.md), only ordinary
`select` branches match by exact name and key through the entire enclosing
path. The path alternates names and keys, such as
`["role", "staff", "mode", "full"]`. Root arguments and subtrees behind
`plural` or `selectordinal` contribute to message totals only. Plural categories
can differ across locales.

Within each path, name and kind, equal occurrences cancel one for one. Branch
and argument order have no effect. A branch with only additions or only removals
cannot establish a style change. For each name and kind the remaining changes
must balance across branches with replacements. This excludes compensation from
a missing branch or a root argument. The helper pairs the remaining values in
deterministic key order up to the smaller count. This pairing describes the
multiset difference and cannot identify individual repeated uses.

Each `branch-format-style-drift` includes both message locations, message ID,
selector path, argument name and kind, default flags and observed styles or
skeletons. Missing messages, incomplete inventories with absent IDs, unavailable
or unsupported syntax, ambiguous select paths or labels, and changed message
totals yield an inconclusive result for the affected ID. Other required
messages are still compared. Diagnostics omit message bodies and parser reasons.

## Limits and evidence

Malformed inputs and limit violations throw. `FORMATJS_PARITY_LIMITS` covers the
inventories, including 50,000 nodes, 16 nested levels, 1,000,000 characters
per inventory and 20,000 diagnostics. Each raw style and skeleton uses the
256-character selector limit. Supply dense arrays and distinct observation,
location, branch and argument objects.

The internal helper has a fixed `static_tool` evidence ceiling. It does not
parse or render messages, fetch locale data, assess translation quality or
decide whether a localized format is appropriate. It supplies no evidence of
sandbox execution, CI or runtime behavior. Package exports and UI are unchanged.

Run `pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/icu-branch-format-style-drift.test.ts`
for the focused tests.
