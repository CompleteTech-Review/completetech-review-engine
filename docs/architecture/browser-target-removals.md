# Browser target removal evidence

`findBrowserTargetRemovals` compares a caller's explicitly required browser
targets with two complete resolved target sets. It matches exact
`(browser, version)` strings. Reordering and repeated tuples do not change the
result; different browser names and version strings remain distinct. Required
targets absent from both sets are reported as `preExistingOmissions`, targets
present before and absent after as `newlyDropped`, and targets absent before and
present after as `restored`.

Each resolution must declare `complete: true` and carry a source revision and a
resolver data revision. Both revisions are returned independently for each
snapshot, so a resolver data change is visible even when the source revision is
unchanged. The comparison does not establish why a target changed: callers must
not attribute a removal to a query edit from these results alone.

The caller supplies already-resolved target sets and requirements. This module
does not fetch browser data, parse Browserslist query syntax, resolve queries, or
define customer support policy. Target lists are limited to 1,000 each, and
browser names, version strings, source revisions and resolver data revisions
must use the normalized identifier form (1–128 ASCII letters, digits, `_`, `.`,
`:`, or `-`; the first character must be a letter, digit or `_`). Exact duplicate
target tuples are collapsed. Completeness is a caller assertion, not verified
against a resolver.

The evidence level is `static_tool`. The comparison contains no claim that
queries ran, data were fetched, tests ran, or browsers were exercised. No input
provenance or support policy is independently authenticated here.
