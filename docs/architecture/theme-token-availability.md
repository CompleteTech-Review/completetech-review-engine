# Theme token availability evidence

`compareThemeTokenAvailability` compares caller-normalized token inventories by
theme name and token key. A key present before and absent afterward is reported
as `token-lost` when the after inventory is complete. When that inventory is
incomplete, the diagnostic is `unknown-availability`; omitted keys cannot be
confirmed missing. A key remains available when its declaration remains under
the same key, including when it is an alias. Source file names from both
inventories are retained in each diagnostic. Inventory order and token values
do not affect the comparison.

The comparison is scoped to themes present on both sides. Removing an entire
theme does not produce one loss diagnostic for every key it contained. The
comparator does not infer token renames: a key removed while another key is
added is still treated as a loss when the after inventory is complete.

This evidence is different from usage resolution in
[`design-token-references`](../../packages/evidence/src/design-token-references.ts):
usage resolution checks whether supplied references resolve through aliases in
one inventory, and it cannot find unused tokens that disappeared. It also
differs from alias retargeting: this comparator checks whether an alias's own
key remains declared, not whether its target changed. A retained alias whose
target is retargeted remains available here; terminal type changes are handled
by the design token type comparator.

This is an offline inventory comparator. It does not collect or authenticate
inventories, generate screenshots, run a browser, or make an automatic review
verdict. Callers must provide normalized inventories and truthful completeness
flags.
