# AccessFirst grid reading order corpus v1

This local corpus replays `evaluateAriaGridIndexOrder` with caller-normalized,
synthetic static observations. It covers disjoint row and column spans, nested
grids that reuse indices, increasing gaps, a harmless overlap, a column-only
comparison, dynamic or unresolved observations, changed-line filtering, and an
unmapped rule in a sibling grid. It does not inspect a DOM or run a browser,
accessibility checker, or assistive technology.

Each expected finding names its axis, grid and row owner, source order, rule,
source position, mapping, and WCAG label. The evaluator emits source locations
and mapped rule data; the corpus test resolves each emitted location to the
unique input observation at that position and scores expected labels one to one.
An expected label is a true positive only when the diagnostic is at that
observation's position and retains its rule mapping and WCAG values. Repeated
indices in separate grids never combine into an expected finding. Clean cases
are counted separately for false positives.

The local replay produced 8 true positives, 0 extras, and 0 misses: precision
1.0 and recall 1.0. Clean-case false positives were 0 across 2 clean cases.
These are measurements of the real offline evaluator against this synthetic
fixture only. Dynamic and unresolved observations remain uncertain; normalized
ownership, source sequence, mapping authority, and changed lines are caller
inputs. The result makes no claim about browser rendering, assistive technology,
real checker execution, external corpus quality, or an approved AccessFirst
floor.
