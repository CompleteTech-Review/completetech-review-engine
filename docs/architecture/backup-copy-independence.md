# Backup copy independence (RecoveryGuard)

`reviewBackupCopyIndependence` compares caller-normalized before and after
inventories for retained backup sets. Each placement carries opaque backup-set,
copy, and destination identities plus a caller-resolved failure-domain identity at
one explicit scope, such as a region or account. The caller supplies the minimum
number of distinct domains to compare against.

## Supported inputs and comparison

- Each inventory contains at most 1,000 placements. Opaque identities are bounded
  ASCII identifiers; URLs, paths, credentials, and display names are not accepted.
- A backup set is assessed only when its opaque identity appears in both
  inventories. Its domain count is the number of distinct domain labels, regardless
  of how many destination identities share each label.
- A current domain shared by multiple copies is reported with its copy and
  destination identities. Renaming an external target does not affect comparison
  when the caller keeps its stable placement identities and domain mapping.
- Every placement must use the one requested scope. Mixed or invalid scopes are
  rejected with a generic validation error. Missing domain labels are accepted as
  unknown evidence, not treated as independent domains.
- A decrease below the caller supplied minimum is reported as
  `decreased-below-minimum`. A count below the minimum without a decrease is
  `below-minimum`; a decrease that still meets the minimum is `decreased`.
  Incomplete inventories or missing labels make the status `unknown`.
- Results are deterministically ordered, input objects are not mutated, and extra
  input properties are not copied into the report.

## Evidence level and limits

Reports use `model_inferred`. Caller-resolved labels are not verified against
storage topology, and different labels do not prove physical failure isolation.
The helper reads no storage, selects no redundancy target, and makes no claim that a
backup ran, is intact, or can be restored. This is an offline package helper; live
normalization and authenticated provenance remain integration work.
