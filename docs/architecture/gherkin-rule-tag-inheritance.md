# Gherkin Rule tag inheritance loss

`traceGherkinRuleTagInheritance` compares caller-decoded before and after
snapshots. A feature contains feature tags and either feature-level scenarios or
Rules. Each Rule has an explicit stable ID, tags, and scenarios. Each scenario
has an explicit stable ID, tags, and optional Examples blocks with explicit
stable IDs. The caller also supplies a mapping from tag strings to fully scoped
issue or project requirement references.

For each retained scenario and each retained Examples block, the projection
resolves the union of feature, current Rule, scenario, and (for a block) local
Examples tags. It reports a link as lost only when the corresponding effective
link existed before, no effective source supplies it after, and the after
snapshot is complete. Each loss includes the prior tag source and the current
scenario or block location. A link retained by another enclosing or local tag
is not reported as lost. Matching uses caller stable IDs, never names or source
positions; duplicate IDs are surfaced as ambiguous and are excluded from loss
claims. Ambiguous tag mappings are not treated as resolved links.

Input arrays and strings are bounded and locations must be normalized relative
paths with positive source lines. The caller must decode and authenticate both
snapshots, assign stable IDs consistently across revisions, provide the tag
mapping, and mark inventory completeness accurately. An incomplete after
snapshot cannot prove absence, so it yields no loss claims. Removed scenarios or
Examples blocks are not treated as retained entities. The module does not parse
or execute Gherkin, evaluate tag expressions, query GitHub, or validate the
caller’s identity and completeness decisions. Results remain `model_inferred`;
they do not establish test execution or requirement satisfaction.
