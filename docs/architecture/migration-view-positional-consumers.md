# Migration view positional consumers

`compareMigrationViewPositionalConsumers` extends the offline view migration
checks to attribute output projection changes on retained public views to
caller-supplied, known positional consumers.

It reuses both `compareMigrationViewOutputs` (`migration-view-output-delta.ts`)
and `compareMigrationViewOutputOrder` (`migration-view-output-order.ts`) for
inventory, projection, and source validation as well as the underlying source
evidence (`underlyingChanges` and `sources`) attached to each consumer
regression diagnostic.

## Matching and attribution rules

Views are matched by exact, case-sensitive `(schema, view)` pairs so same-named
views in different schemas remain separate.

For each consumer with `retained: true`:

1. **Previous-projection verification (stale-binding guard):** Every supplied
   ordinal binding `{ ordinal, expectedName, expectedType }` is first checked
   against the view's `before` projection.
   - If the view does not exist in `before`, every binding for that consumer is
     recorded in `staleBindings` with `reason: "view-not-in-before"`.
   - If the view exists in `before` and `after` (a retained view) and the
     binding's `ordinal` does not exist in `before`, it is recorded in
     `staleBindings` with `reason: "ordinal-not-in-before"`.
   - If the column at `ordinal` in `before` has a different exact `name` or
     `type` than the binding expects, it is recorded in `staleBindings` with
     `reason: "projection-mismatch"` and the `actualPrevious` column metadata.
   - Stale bindings are never reported as regressions in `diagnostics`.
2. **After-projection attribution:** For each binding that matched `before` on a
   retained view, the checker resolves `ordinal` in the `after` projection and
   records an entry in `affectedBindings` when the expected field breaks:
   - `outside-projection`: no column exists at `ordinal` in `after`
     (`actualName: null`, `actualType: null`).
   - `name-changed`: `ordinal` now resolves to a column with a different exact
     `name` and the same `type`.
   - `type-changed`: `ordinal` now resolves to a column with the same `name` and
     a different exact `type`.
   - `name-and-type-changed`: `ordinal` now resolves to a column with both a
     different `name` and a different `type`.
3. **Diagnostic emission:** When at least one verified binding regresses for a
   retained consumer on a retained view, one `positional-consumer-regression`
   diagnostic is emitted with `consumerId`, `view`, `affectedBindings` (sorted
   by `ordinal`), `underlyingChanges` (deduplicated change codes from
   `migration-view-output-delta` and `migration-view-output-order`), and the
   normalized, sorted `sources` from those underlying diagnostics.

Unchanged projections, safe appends at new ordinals, removals of unconsumed
trailing columns, non-retained consumers (`retained: false`), and dropped views
(absent from `after`) do not emit `positional-consumer-regression` diagnostics.

## Input assumptions and bounds

- Inventory, projection, column, and source validation inherit all rules and
  bounds from `migration-view-output-delta.ts` and
  `migration-view-output-order.ts`: both inventories and every projection must
  declare `complete: true`, with at most 1,000 views per inventory, 1,000
  columns per view, 256 characters per identifier or type string, and 1 to 100
  unique source references with normalized relative paths up to 512 characters
  and positive safe integer line numbers.
- `consumers` must be a dense array of at most 1,000 entries and at most
  100,000 bindings in total across all consumers.
- Each consumer must have a non-blank `id` (at most 256 characters, no ASCII
  control characters), a valid `{ schema, view }` identity, a boolean `retained`
  flag, and a non-empty dense `bindings` array (at most 1,000 bindings).
- `(id, view.schema, view.view)` pairs must be unique across `consumers`, and
  `ordinal` values must be unique positive safe integers within each consumer's
  `bindings`.
- Diagnostics are deterministically sorted by `(schema, view, consumerId)`,
  `affectedBindings` by `ordinal`, and `staleBindings` by
  `(schema, view, consumerId, ordinal)`. Inputs are not mutated.

## Limits of supplied consumer coverage

- **Known-consumer coverage only:** This check can only attribute impact to the
  positional consumers explicitly supplied by the caller. Uncatalogued,
  external, ad-hoc (`SELECT *`), BI, reporting, or dynamically generated
  positional queries omitted from `consumers` are invisible to this check. An
  empty `diagnostics` list means no verified regression was found among the
  supplied bindings—it is not proof that no positional consumer will break.
- **Stale bindings are coverage gaps, not verified safety:** Bindings listed in
  `staleBindings` did not match the `before` projection and were skipped to
  avoid false regressions. Callers must treat `staleBindings` as outdated
  consumer metadata that needs refreshing before relying on an empty
  `diagnostics` result.
- **Caller-asserted retention:** Consumers with `retained: false` are excluded
  from regression reporting on the assumption that the consumer is removed or
  updated atomically with the migration. This helper cannot verify that
  application code, ETL jobs, or downstream queries actually shipped in sync.
- **Retained views only:** Consistent with `migration-view-output-delta.ts` and
  `migration-view-output-order.ts`, dropped views are ignored here. Breaking
  consumers by deleting an entire view must be caught by view-removal or
  dependency checks.
- **Exact normalized string comparison:** Column names and types are compared
  with exact, case-sensitive string equality on caller-normalized values.
  Database-specific implicit casts, type widening, driver coercion, query
  semantics, and runtime row values are out of scope.
- **Offline, internal scope:** This helper is internal and offline. It is not
  exported from `@ctr/evidence`'s package entrypoint and performs no SQL
  parsing, database connections, migration execution, sandbox tool invocations,
  or I/O.
- **Evidence ceiling:** Provenance reports `validatorVersion: "1.0.0"` and
  `maxEvidenceLevel: "static_tool"` as a ceiling; it does not claim that any
  external tool, database test, sandbox run, or CI job executed.
