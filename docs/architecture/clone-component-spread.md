# Offline cross-component clone spread detection

`detectCloneComponentSpread` compares two complete, caller-normalized jscpd clone
snapshots (`base` and `head`) against caller-supplied complete component inventories
and changed head lines. It identifies duplicate blocks that newly connect two
distinct components (`newly_connected`) or expand an already connected component
pair with additional canonical duplicate pairs or distinct affected files
(`expanded_pair`).

Both snapshots must be marked `complete: true`, supply complete component
inventories (`complete: true`), carry trusted Tier 0 `jscpd` provenance with the
same tool version, and declare origin `executed`. Head changed-line overlap and
execution provenance checks are delegated to `correlateCloneBlocks`. Non-executed
origins (`caller_claimed`, `model_inferred`), mismatched tool versions, incomplete
reports or inventories, and unknown origins are rejected with fixed normalization
errors. Only `static_tool` evidence is emitted.

Every clone block path is validated as a repository-relative POSIX path (a single
leading `./` is normalized) and resolved strictly against its snapshot's component
inventory. Missing ownership is rejected instead of inventing folder ownership
rules. Duplicate normalized paths in an inventory and invalid or padded component
names are rejected. Same-component clone pairs are ignored.

Block pairs and unordered component pairs are canonicalized deterministically so
reversed duplicate pairs collapse. Each diagnostic aggregates distinct canonical
pair counts, distinct file counts, a sorted list of affected files on `head`, and
a deterministic example of a changed duplicate pair. Overlapping clone ranges with
distinct coordinates remain distinct pairs while deduplicating affected files. At
most 2,000 clone pairs per snapshot and 5,000 inventory entries per snapshot are
accepted. No code excerpts or arbitrary report metadata are retained.

This internal offline helper does not run jscpd, parse raw report text, infer
component ownership from directory structure, or wire into live ingestion or UI.
Owners must supply complete trusted runs, component inventories and integrations.
No tests, drills, or load tests are implied by this evidence.
