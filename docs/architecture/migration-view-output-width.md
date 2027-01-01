# Migration view output width

`compareMigrationViewOutputWidth` compares caller-normalized, complete before and
after view projections to detect retained output columns that expose a narrower
**bounded `varchar` character width** while their exact **name**, **ordinal position**,
and canonical **`pg_catalog.varchar` base type** stay unchanged.

Views are matched by exact, case-sensitive `(schema, view)` identity. Columns within
a retained view are matched by exact, case-sensitive `name`. For each retained column
whose `ordinal` is unchanged, whose `resolvedType` is `pg_catalog.varchar` on both
sides, and whose `effectiveWidth` is known on both sides, the comparator reports a
narrowing when:

- `previousWidth` is `{ kind: 'unlimited' }` and `nextWidth` is
  `{ kind: 'bounded', maxChars: N }`, or
- `previousWidth` is `{ kind: 'bounded', maxChars: M }` and `nextWidth` is
  `{ kind: 'bounded', maxChars: N }` with `N < M`.

When a narrowing is found, it emits a `view-output-width-narrowed` diagnostic
containing:

- `view`: `{ schema, view }`
- `column`: exact output column name
- `ordinal`: stable positive safe integer position
- `baseType`: `{ schema: 'pg_catalog', name: 'varchar' }`
- `previousWidth`: `{ kind: 'bounded', maxChars }` or `{ kind: 'unlimited' }`
- `nextWidth`: `{ kind: 'bounded', maxChars }`
- `previousSource` / `nextSource`: source `{ path, line }` coordinates from the
  `before` and `after` view projections

## Supported input and bounds

- Both inventories (`before`, `after`) and every view projection must set
  `complete: true`.
- Each view projection supplies a single `source` coordinate (`path`, `line`),
  validated to at most 512 characters using `[A-Za-z0-9_./-]` with no empty, `.`, or
  `..` path segments and a positive safe integer `line`.
- Within each inventory, `(schema, view)` pairs must be unique.
- Within each view projection, column `name` values must be unique and `ordinal`
  values must be unique positive safe integers.
- Each column requires `resolvedType` to be either a canonical `{ schema, name }`
  object or `null` when resolution is unknown. An optional `displayType` string is
  validated if supplied, but never used for type or width comparisons.
- Each column requires `effectiveWidth` to be one of:
  - `{ kind: 'bounded', maxChars }` where `maxChars` is a positive safe integer (`>= 1`)
  - `{ kind: 'unlimited' }`
  - `{ kind: 'unknown' }`
- Bounds follow `migration-view-column-types.ts`: at most 1,000 views per inventory,
  1,000 columns per view, 256 characters per identifier/type/display string, and
  512 characters per source path.
- Nonpositive, non-integer, `NaN`, and infinite `maxChars` values, control characters,
  empty or whitespace-only strings, and sparse arrays are rejected.
- Diagnostics are deterministically sorted by `(view.schema, view.view, ordinal, column)`.
  Inputs are not mutated.

## Scope and limitations

- This helper is internal and offline. It is not exported from `@ctr/evidence`'s
  package entrypoint and executes no SQL, external tools, or I/O.
- Equal limits, widenings, bounded-to-unlimited transitions, unlimited-to-unlimited
  transitions, added outputs, removed outputs, added views, dropped views, and columns
  whose `ordinal` shifted are excluded.
- Columns with unknown `effectiveWidth`, unknown `resolvedType`, changed base type, or
  non-`pg_catalog.varchar` base types are skipped without claiming safety or
  incompatibility.
- The helper compares only caller-supplied effective `varchar` typemods on the view
  output itself. It does not infer widths from underlying tables, parse or evaluate
  SQL expressions, handle `char(n)`/`bpchar` or other bounded types, or claim that
  stored values were truncated.
- Callers are responsible for inventory completeness, accurate typemod extraction,
  canonical type resolution, authorization, and binding source coordinates to the
  reviewed revisions.
- Provenance reports `validatorVersion: "1.0.0"` and `maxEvidenceLevel: "static_tool"`
  as a ceiling; it does not claim that any external tool, sandbox, or CI job ran.
