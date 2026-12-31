# AccessFirst ARIA sort ownership corpus v1

This local evaluation replays `evaluateAriaSortOwnership` using only normalized,
synthetic static evidence. It does not run an accessibility tool, inspect a DOM,
resolve table ownership, or make a runtime accessibility claim. The fixture binds
caller supplied execution provenance and the reviewed WCAG mapping so the replay
can check the evaluator's static path.

The cases cover competing row and column sort declarations in separate grids with
the same header name and source file, two independent tables with one active sort
each, explicit `none`, dynamic values, unresolved owners, repeated evidence, and a
corrected head. Every unique source location has an independent expected owner,
role, rule, mapping, WCAG criterion, changed-line classification, and diagnostic
expectation. Duplicate observations share one expected location because the
evaluator collapses identical evidence.

Diagnostic scoring uses exact path, line, optional column, rule, mapping, finding
type, WCAG label, and static evidence label. Labels are matched one to one. The
deliberate relocation check moves one finding from the first grid to another grid
while preserving the count; it produces one extra and one miss. Dynamic and
unresolved observations are reported separately as uncertain and do not enter the
diagnostic precision or recall denominator.

The local corpus result is 5 true positives, 0 extras, and 0 misses: precision
1.0 and recall 1.0. Two observations remain uncertain (one dynamic and one with
unresolved ownership). The deliberate relocation case scores 2 true positives,
1 extra, and 1 miss: precision and recall are both 2/3. These are local synthetic
static-path measurements only; they do not establish tool execution provenance,
mapping authority, external corpus quality, or an AccessFirst release floor.
