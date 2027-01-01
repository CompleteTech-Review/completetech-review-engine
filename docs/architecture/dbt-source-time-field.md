# dbt source freshness timestamp field review

`compareDbtSourceTimeField` compares caller-decoded source timestamp field identities for dbt sources retained in both inventories. Sources match by qualified `unique_id`, including package, and duplicate IDs or inventories over 5,000 sources are rejected. Output is sorted so input ordering does not affect findings.

A comparison is made only when effective freshness is resolved and at least one threshold is active on both sides. `freshness: null` and explicitly null thresholds represent disabled checks. A `loaded_at_field` of `null` is explicit absence; an omitted field, unresolved inheritance, incomplete threshold metadata, or a non-simple field expression yields a diagnostic and no loss claim. Accepted identities are simple dotted identifiers, trimmed and normalized to lowercase. The helper never parses or evaluates SQL, and findings contain normalized identities only.

Removal or replacement findings carry the qualified source ID and `revision: head`, and are `model_inferred`. They describe a change in supplied configuration; they do not establish that source data is stale, a freshness query ran, or data was read. Threshold reductions and tolerance changes remain the responsibility of `compareDbtSourceFreshness`.

Evidence is limited to the caller-provided inventories and their completeness. The focused test command is `pnpm --filter @ctr/evidence exec vitest run test/dbt-source-time-field.test.ts`.
