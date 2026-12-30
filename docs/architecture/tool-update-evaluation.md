# Offline tool-pack update evaluation

`evaluateToolUpdate` compares two caller-validated v1 tool-pack inventories. It
sorts tool identifiers and identifies additions, removals, version changes and
normalizer changes. Identical inventories return `unchanged`. Each changed tool,
including an addition or removal, requires a baseline and candidate evaluation
receipt and a separate trusted binding for each side. A binding associates the
tool ID with the canonical `evaluationDocumentDigest` of the whole before or
after inventory and the corresponding receipt. Obtain bindings independently
from the supplied receipts; constructing bindings from unverified claims proves
nothing. Missing, duplicate, swapped or mismatched bindings or evaluations fail
the gate. Baseline and candidate receipts must each contain a nonempty case
inventory with unique case IDs. Their membership, `expectedFindings` and `clean`
flags must match by case ID, independently of result order, before
`comparePrecision` applies the supplied policy. This prevents aggregate counts
from passing with empty, duplicated, substituted or relabeled case coverage.
Regressions and incomparable outcomes fail, and equality at the threshold passes.
If either changed inventory exceeds the digest helper's size or node limits, or
otherwise cannot be digested, the gate returns `failed` with null comparisons for
all changes. Identical inventories do not need to be digested.

The caller must validate inventories against the tool-pack schema and independently
authenticate tenant-scoped receipts and bindings. Receipts and their digests do not
prove which tools ran. The caller must establish from trusted execution records
that each evaluation covers the indicated tool and inventory, including the
meaningful baseline or candidate for additions and removals. The gate neither
runs tools nor authenticates execution, chooses a threshold, activates a pack, or
enforces a merge check. Owners must select policy and integrate authorized
execution and enforcement. Existing tool-pack ingestion records tool name and
version as evidence provenance; this gate does not establish that every artifact
in every path records pins.
