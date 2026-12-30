# ModelGuard output branch discriminator comparison

`compareModelOutputBranchDiscriminators` compares decoded output schemas in a narrow, offline subset: a top-level inline `oneOf` with object alternatives, where each alternative requires the caller-named property and gives that property a string `const`. The caller supplies the discriminator property name; the helper does not infer one. References and unsupported compositions, missing alternatives or discriminator schemas, and optional discriminators produce one `inconclusive` diagnostic.

Alternatives are matched by their direct discriminator tag, so branch order does not affect the result. A tag present before and absent after is reported as removed. When a tag that was unique before occurs more than once after, it is reported as ambiguous. New unique tags are accepted without a diagnostic. Other constants, including nested constants, do not participate in dispatch comparison.

Inputs use the schema comparators' decoded JSON traversal limits. Diagnostics are sorted by tag and code and carry `model_inferred` evidence. This is structural evidence only: the helper does not resolve references, execute prompts, validate generated responses, or change runtime schema policy.
