# Enum presence resolution corpus v1

Versioned synthetic evaluation fixtures for replaying `diffProtobufEnumPresence` across packages that define the same short enum name (`Status`), distinguishing `alpha.v1.Status` from `beta.v1.Status` by fully qualified identity, message identity, field number, and source location. No `protoc`, `buf`, or external evaluation repository is executed.

## Fixture layout

- `base.json`: shared normalized descriptor fixture containing `alpha.v1.Order` (with explicitly present `order_status` losing presence on `after`, preserved sibling `fallback_status`, real oneof member `choice_status`, repeated control `history_statuses`, and enum-type switch `priority_status` from `alpha.v1.Status` to `alpha.v1.Priority`) and `beta.v1.Invoice` (unrelated package sharing the short enum name `Status` with preserved explicit presence).
- `corpus.json`: version `1` dataset deriving every case from `base.json` with stable case IDs, full normalized inputs (`before`, `after`, `beforeEnums`, `afterEnums`), and hand-labelled `expected` outcomes.

## Label schema

Each case carries an `expected` object with an `outcome` field:

- `outcome: "determinate"`
  - `validatorVersion`: `"1.0.0"`.
  - `status`: `"compared"`.
  - `diagnostics`: exact ordered list of expected `ProtobufEnumPresenceDiagnostic` entries. An empty array (`[]`) means a clean comparison with no lost explicit enum presence.
  - Each `lost-explicit-enum-presence` diagnostic records exact `fullName`, `fieldNumber`, `fieldName`, `enumType`, `beforePresence`, `afterPresence`, `beforeSource`, `afterSource`, and `evidenceLevel: "static_tool"`.
- `outcome: "unknown"`
  - `validatorVersion`: `"1.0.0"`.
  - `status`: `"inconclusive"`.
  - `uncertaintyCodes`: sorted unique list of uncertainty diagnostic codes expected for the case (`incomplete-enum`, `unresolved-enum-type`, `inventory-incomplete`, `enum-inventory-unknown`, `incomplete-message`, `unavailable-syntax`).
  - `diagnostics`: exact ordered list of all diagnostics produced, including any surviving `lost-explicit-enum-presence` diagnostic when only an unrelated package or message is incomplete.
  - Unknown cases are accounted for separately from determinate precision and recall and are never treated as clean comparisons.

## Cases

| Case ID | Outcome | Purpose |
| --- | --- | --- |
| `shared-short-name-presence-loss` | `determinate` | Exact baseline from `base.json`: `alpha.v1.Order.order_status` (field 1) loses presence while sibling, real oneof, repeated control, type switch, and `beta.v1.Invoice` remain clean |
| `shared-short-name-clean-control` | `determinate` | Clean negative: `order_status` keeps `synthetic_optional`; repeated control syntax change and enum-type switch produce no diagnostics |
| `real-oneof-presence-loss` | `determinate` | `alpha.v1.Order.choice_status` (field 3) leaves its real oneof while `order_status` (field 1) stays optional |
| `shared-short-name-permuted-order` | `determinate` | Same delta as baseline with reversed message, field, and enum type ordering on both sides |
| `affected-enum-incomplete-before` | `unknown` | `alpha.v1.Status` marked incomplete on `before`; suppresses comparison of `alpha.v1.Order` fields |
| `affected-enum-incomplete-after` | `unknown` | `alpha.v1.Status` marked incomplete on `after`; suppresses comparison of `alpha.v1.Order` fields |
| `unrelated-enum-incomplete` | `unknown` | `beta.v1.Status` marked incomplete on `after`; marks result inconclusive while still reporting `alpha.v1.Order` field 1 |
| `affected-enum-unresolved-after` | `unknown` | `alpha.v1.Status` omitted from `afterEnums`; emits `unresolved-enum-type` with exact field numbers and source refs, suppressing presence loss |
| `unrelated-enum-unresolved-before` | `unknown` | `beta.v1.Status` omitted from `beforeEnums`; emits `unresolved-enum-type` for `beta.v1.Invoice` while still reporting `alpha.v1.Order` field 1 |
| `field-inventory-incomplete-after` | `unknown` | `after.status` is `"incomplete"`; suppresses field comparison across all messages |
| `enum-inventory-unknown-before` | `unknown` | `beforeEnums.status` is `"unknown"`; suppresses comparison across all enum fields |
| `affected-message-incomplete-before` | `unknown` | `alpha.v1.Order.incomplete` is `true` on `before`; suppresses comparison of `alpha.v1.Order` |
| `unrelated-message-incomplete-after` | `unknown` | `beta.v1.Invoice.incomplete` is `true` on `after`; marks result inconclusive while still reporting `alpha.v1.Order` field 1 |
| `affected-field-unknown-syntax` | `unknown` | `alpha.v1.Order.order_status` omits `syntax` on `before`; emits `unavailable-syntax` and suppresses presence loss |

## Scoring

The Vitest replay checks `base.json` equality with `shared-short-name-presence-loss`, verifies input immutability, checks exact diagnostic attribution and uncertainty on every case, asserts invariance under reversed descriptor ordering across all cases, scores precision and recall over determinate diagnostic tuples only, reports unknown cases separately, and confirms the scorer catches both a missed positive and a spurious diagnostic.

## Local Vitest command

From the repository root (with one worker):

```bash
pnpm --filter @ctr/evidence exec vitest run test/enum-presence-resolution-corpus.test.ts --maxWorkers 1
```
