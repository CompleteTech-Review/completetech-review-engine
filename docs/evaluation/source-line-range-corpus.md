# Source line range evaluation corpus

`source-line-range-corpus-v1` is a fictional offline replay for
`validateDocLinkLineRanges`. Its supplied head inventories represent target files
that may have been shortened in a pull request. Cases cover the final valid line,
a partially out-of-range span, reversed coordinates, a known empty target, a
missing line count, and a missing file under both complete and partial
inventories. A relative link with a query is repeated at two source lines, and an
ordinary heading anchor is included as a negative example.

The Vitest replay compares every diagnostic one to one by case, code, link index,
source path, source line, and target path. The six scorable expected diagnostics
produce 6 true positives, 0 false positives and 0 false negatives: precision
1.00 and recall 1.00. The two unavailable-evidence diagnostics are scored
separately (one `line-count-unavailable`, one `inventory-incomplete`) and produce
2 true positives, 0 false positives and 0 false negatives: precision 1.00 and
recall 1.00. Removing one of the two repeated labels yields 1 true positive and
1 false positive, lowering precision to 0.50 while recall remains 1.00.

Missing evidence is kept distinct from invalid coordinates: unavailable line
counts and partial inventories do not count as coordinate errors. Replay uses
only the fixture and pure validator; it performs no filesystem lookup or link
request. Results measure this small synthetic corpus only. They do not establish
live extraction quality, authenticated revision identity, production
performance, external evaluation results, or a quality floor.
