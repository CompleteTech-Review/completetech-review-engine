# Migration CHECK validation comparison

`compareMigrationCheckValidation` compares caller-normalized CHECK constraint
inventories by qualified relation (`schema`, `table`) and constraint name. The
caller supplies an explicit opaque `definitionIdentity` for the normalized
predicate and a validation state of `validated`, `unvalidated` or `unknown`.
Validation describes existing rows; enforcement of new writes is a separate
property handled by the CHECK enforcement comparator.

A retained constraint emits `check-validation-lost` only when both inventories
are complete, the definition identity is unchanged, and validation changes from
`validated` to `unvalidated`. A different definition identity emits
`check-definition-replaced`, never a regression. Unknown validation emits
`check-validation-unknown`. Incomplete inventories emit a side-specific
`check-validation-inventory-incomplete` diagnostic and suppress comparisons.
Regained validation, additions, removals and renamed constraints are silent.
Duplicate qualified identities are rejected. Inputs are bounded to 10,000
constraints per inventory and 100 validated source coordinates; results and
source coordinates are deterministic.

This internal offline helper accepts normalized metadata and source path/line
coordinates, and does not accept or carry SQL. It does not parse SQL, connect to
a database, infer validation state or enforcement, or verify inventory
completeness or caller-provided definition identities. Its maximum evidence
level is `static_tool`; no live database or migration execution is implied.
