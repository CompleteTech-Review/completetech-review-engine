# Gherkin background prerequisite parameter shadows

`detectGherkinBackgroundParameterShadows` accepts caller-decoded feature records with explicit feature, rule and scenario ownership. Each prerequisite has a caller-normalized single-valued fact identifier, a literal value or a `<column>` token, a source line and requirement references. Feature backgrounds apply to every scenario in that feature; rule backgrounds apply only to scenarios assigned to that rule. Sibling rules are kept separate.

For a scenario outline, callers provide bounded example rows with explicit column-to-literal bindings. The projection substitutes those bindings into background and scenario fact values and emits one review candidate per differing same-fact pair and example row. Missing bindings are rejected. Equal values are ignored. Only supplied prerequisite facts are examined: free text is not interpreted, and state-changing steps are not modeled.

Candidates retain both prerequisite source locations, ownership, example row location when present, and the union of requirement references from the background fact, scenario fact and scenario. Authorized links are correlated as `model_inferred`; this is review evidence and does not establish runtime behavior or a confirmed defect.

Inputs and expanded example rows are capped at 10,000 records and source lines at one million. The caller must authenticate the normalized facts, explicit ownership, row bindings and authorized links against the reviewed revision. This internal projection does not parse Gherkin, infer single-valued facts, prove that a fact is truly single-valued, infer links from prose, execute scenarios, or validate that caller-supplied locations and bindings are accurate.
