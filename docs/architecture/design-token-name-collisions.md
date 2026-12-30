# Design token name collisions

`compareDesignTokenNameCollisions` compares caller-supplied normalized token exports before and after a revision. Each declaration explicitly supplies its exact theme, export scope, source token key, emitted CSS custom property name, and source file and line. The comparator does not derive custom property names or infer a transform.

Groups use exact theme, scope, and emitted name strings. CSS custom property names remain case-sensitive. A diagnostic is emitted for each newly competing pair of distinct keys sharing one emitted name. Existing pairs are not repeated; if a new key joins an old collision, only pairs involving that new key are reported. Each side of a pair retains sorted, unique source locations. Repeated copies of the same key declaration do not become competing definitions.

Both declaration inventories must be marked complete for a conclusive comparison. If either is incomplete, the result is inconclusive and contains no diagnostics. Inputs are bounded to 20,000 aggregate declarations, 1,024 characters per label, and 1,000,000 aggregate label characters. Comparisons exceeding 10,000 candidate pairs or 100,000 diagnostic locations return inconclusive with no diagnostics. Locations are caller supplied and checked for positive integer lines; file paths are not authenticated or read.

This helper compares normalized evidence only. It does not parse source files, run a stylesheet processor, inspect rendered appearance, establish inventory completeness, or prove that a tool ran. The evidence ceiling is `model_inferred`; a trusted producer must supply complete inventories and accurate source locations.
