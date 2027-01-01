# dbt model alias consumer swap

`detectDbtModelAliasConsumerSwaps` compares caller-resolved `before` and `after` dbt model inventories alongside explicitly bound consumers. It detects when a physical relation retains its exact normalized `(database, schema, identifier)` tuple (reusing `DbtRelationModel` from `dbt-model-alias-collisions.ts`) while a different logical dbt model produces it for that consumer.

Both sides are resolved independently with no database reads, SQL evaluation, Jinja parsing, or warehouse identifier case-folding assumptions. Active ownership includes only enabled, non-ephemeral models whose database, schema, and identifier components are all resolved. Consumers pinned to `logical_model` IDs and consumers pinned to `physical_relation` tuples are tracked separately in `logical_model_consumers` and `physical_relation_consumers`, and a binding that switches kind between sides produces a `binding-kind-changed` diagnostic instead of mixing the two categories.

The detector covers:

- Two-way alias exchanges without any collision.
- Moved consumers whose logical producer is preserved (not reported as swaps).
- Identical aliases in different schemas compared by the full tuple.
- Disabled models excluded from active ownership, with disabled logical bindings reported as inconclusive diagnostics.
- Ambiguous letter-case variants (active models or physical consumer targets that differ only by case) reported as `ambiguous-case` diagnostics without assuming warehouse folding.

Inputs are capped at 5,000 models and 5,000 consumers per side; emitted swaps and diagnostics are each capped at 5,000 with explicit omitted counts. All findings and diagnostics are deterministic and labeled `model_inferred`: they describe the supplied offline inventories and do not imply database execution or that dbt ran. The helper is not re-exported from the package entry point.
