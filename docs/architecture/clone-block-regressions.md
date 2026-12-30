# CleanCode clone block regressions

`compareCloneBlockRegressions` compares caller-normalized clone-pair inventories from
two snapshots. Each block must have a stable, caller-supplied identity that denotes the
same block across snapshots. Pair identity is the unordered pair of block IDs, so
endpoint order and line movement do not make an existing pair appear new. Repeated
reports of one pair are collapsed; separate pairs that share an endpoint remain
separate.

Only pairs present in the complete head inventory and absent from the complete base
inventory are candidates. The helper returns a candidate only when one or both current
block ranges intersect caller-supplied changed lines. Returned ranges always use head
coordinates, and the result does not include source snippets. An incomplete snapshot
or an ID that maps to conflicting coordinates makes the comparison inconclusive and
returns no regressions. Inputs are limited to 2,000 pairs per snapshot, 256 characters
per block ID, and the path and changed-line limits enforced by the shared evidence
normalizer.

The caller is responsible for collecting complete inventories, assigning reliable
identities across snapshots, and determining which lines changed. This bounded helper
does not execute or validate jscpd and does not independently establish that clone
matches are correct. Its evidence ceiling is `static_tool`; a result may support static
tool evidence only when the caller supplies trustworthy executed-tool provenance.
