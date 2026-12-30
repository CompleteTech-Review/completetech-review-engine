# Protobuf Map Wire Types Corpus v1

Synthetic offline evaluation corpus for `diffProtobufMapTypes` in `@ctr/evidence`.
It exercises caller-normalized protobuf map metadata without invoking `buf` or parsing descriptors.

## Fixture layout

`corpus.json` contains two top-level arrays:

- `cases`: determinate comparisons (`category: "determinate"`) and incomplete/unknown inventory comparisons (`category: "unknown"`).
- `invalidCases`: illegal protobuf map key inputs verified separately from determinate comparisons.

## Labels

Each expected diagnostic in `cases` is authored independently of the implementation:

- **Change direction and target** (`changed-map-key-type` or `changed-map-value-type`):
  - `fullName`: fully qualified containing message name.
  - `fieldNumber`: retained map field number within that message.
  - `beforeType` / `afterType`: before and after key scalar name or value type object (`{ kind, identity }`).
  - `beforeSource` / `afterSource`: optional `{ file, line }` source references from each revision.
  - `evidenceLevel`: `"static_tool"`.
- **Inventory completeness** (`map-inventory-incomplete` or `map-inventory-unknown`):
  - `side`: `"before"` or `"after"`.
  - `evidenceLevel`: `"static_tool"`.

## Case coverage

- `changed-key-type`: retained map with a changed legal key type.
- `changed-scalar-value-type`: retained map with a changed scalar value type.
- `same-short-message-distinct-packages`: retained map whose value message keeps the same short name (`Record`) across distinct packages (`alpha.v1` vs `beta.v1`).
- `simultaneous-key-and-value-change`: retained map with both key and value type changes reported separately.
- `entry-rename-suppressed`: retained map whose synthetic `entryName` changed; component drift is suppressed.
- `unrelated-field-numbers`: maps in the same message with non-overlapping field numbers.
- `unchanged-map-clean`: retained identical map with no drift.
- `incomplete-metadata-retains-deltas`: `incomplete` before and `unknown` after inventories yielding `inconclusive` status while retaining the observed key-type delta.
- `invalidCases`: `float`, `bytes`, `double`, and message (`acme.v1.Key`) keys rejected with `invalid normalized input`.

## Scoring

Precision and recall are computed only over `category: "determinate"` cases by exact match on the full labeled diagnostic (including `beforeType`, `afterType`, source attribution, and `evidenceLevel`). `category: "unknown"` cases and `invalidCases` are reported and asserted separately so they do not skew determinate scores.

## Running locally

From the repository root, run the corpus test with a single Vitest worker:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/map-wire-types-corpus.test.ts
```
