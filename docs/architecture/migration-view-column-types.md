# Migration view column types

`compareMigrationViewColumnTypes` compares caller-normalized, complete before and
after view projections to catch retained output columns whose **resolved canonical
type** changed while their exact **name** and **ordinal position** stayed stable.

Views are matched by exact, case-sensitive `(schema, view)` identity. Columns within
a retained view are matched by exact, case-sensitive `name`. For each retained column
whose `ordinal` is unchanged and whose `resolvedType` is known on both sides, the
comparator checks exact equality on the canonical type identity `(schema, name)`.

When a mismatch is found, it emits a `view-column-type-changed` diagnostic containing:

- `view`: `{ schema, view }`
- `column`: exact output column name
- `ordinal`: stable positive safe integer position
- `previousType` / `nextType`: canonical `{ schema, name }` type identities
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
  validated if supplied, but never used for type equality.
- Bounds follow `migration-view-output-delta.ts`: at most 1,000 views per inventory,
  1,000 columns per view, 256 characters per identifier/type/display string, and
  512 characters per source path.
- Control characters, empty or whitespace-only strings, and sparse arrays are
  rejected.
- Diagnostics are deterministically sorted by `(view.schema, view.view, ordinal, column)`.
  Inputs are not mutated.

## Scope and limitations

- This helper is internal and offline. It is not exported from `@ctr/evidence`'s
  package entrypoint and executes no SQL, external tools, or I/O.
- Only retained columns with unchanged `ordinal` are compared. Reordered columns,
  columns shifted by an insertion, added outputs, removed outputs, added views, and
  dropped views are excluded.
- Columns with unknown type resolution (`resolvedType: null`) on either side are
  skipped without claiming equality or incompatibility.
- Type equality is strictly exact canonical `(schema, name)` equality. No
  dialect-specific type compatibility, alias resolution, widening, or cast rules are
  inferred; callers must supply canonical resolved identities (including schema to
  avoid conflating same-named user types).
- Equal resolved aliases with differing `displayType` text produce no diagnostic,
  while a changed canonical identity with identical `displayType` text is reported.
- Callers are responsible for inventory completeness, accurate type resolution,
  authorization, and binding source coordinates to the reviewed revisions.
- Provenance reports `validatorVersion: "1.0.0"` and `maxEvidenceLevel: "static_tool"`
  as a ceiling; it does not claim that any external tool, sandbox, or CI job ran.
