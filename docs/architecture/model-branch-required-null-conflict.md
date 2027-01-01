# ModelGuard required branch null conflict comparison

`compareModelBranchRequiredNullConflicts` compares two decoded object schemas offline. It reports a newly impossible `oneOf` branch when a field is required by the parent or branch and the branch's supported type constraint admits only null values the parent rejects, or admits only non-null values where the parent permits only null.

## Accepted subset and semantics

Each root and branch is an inline object with `type: 'object'`, explicit `properties`, and an optional `required` list. The root also has a nonempty `oneOf`. Field types are one supported primitive (`string`, `number`, `integer`, `boolean`, or `null`) or a two-member union of one non-null primitive and `null`. Each branch has one required string `const` property that uniquely identifies it; branch order is irrelevant. A field is compared only when the same property has supported types in both parents and both corresponding branches.

An omission remains satisfiable when neither the parent nor the branch requires the field. Required fields use JSON Schema's intersection semantics for the narrow null check. Duplicate tags, references, composition keywords, unsupported schemas, malformed inputs, cycles, and inputs beyond the traversal limits produce one `inconclusive` diagnostic without partial findings. Diagnostics contain a branch tag, property path, and reason code, and never include output samples. Evidence is `model_inferred`; this helper does not solve general schemas, invoke a provider, validate runtime output, or change package exports.
