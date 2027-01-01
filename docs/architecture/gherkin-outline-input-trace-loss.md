# Gherkin outline input trace loss

`analyzeGherkinOutlineInputTraceLoss` compares caller-parsed before and after
Scenario Outline inventories. The caller explicitly classifies input columns;
the module never infers them from steps or expected outputs. It reuses
`analyzeGherkinExampleBindings` for usable row filtering and authorized
requirement attribution.

Tuple sets are scoped by authorized requirement and stable outline identity
(feature path plus outline name). Examples block identity, source line changes,
row order, and columns outside the caller-designated input set do not affect the
comparison. A tuple is reported only when every linked occurrence is absent
from the current inventory. Reports contain the previous row coordinates and
input column names, but no cell values. Duplicate occurrences therefore retain
the tuple until the last occurrence disappears, and moving an Examples block
does not create a loss.

Both inventories must be complete, row expansion must be complete, links must
resolve uniquely, and all usable linked blocks must contain the designated input
columns. Otherwise the result is `inconclusive` with no losses. Evidence is
capped at `model_inferred`; this helper does not parse source files, fetch
GitHub data, execute scenarios, or make public exports. Callers must bind each
inventory to its intended revision and provide truthful completeness flags.
