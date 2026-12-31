# Project field and option preservation

`planProjectAdditions` proposes missing fields and options from one complete Project
inventory. `verifyProjectOptionPreservation` compares complete pre-write and post-write
field inventories for that same Project. It matches fields and options by ID, then
checks field names and types, option names, and each option's parent field. Inventory
order is irrelevant, and unrelated customer fields or options may be added.

Every proposed field must appear exactly once with its expected type, and every
option proposed on a new field must appear exactly once under that field. Each
proposed option on an existing field must also resolve exactly once. The result
returns fresh field and option IDs from the post-write inventory so a caller can
use them for further verification. A second planning pass over a converged
inventory has no field or option proposals.

Changes to an existing field or option, a missing proposal, or a proposal that
cannot be uniquely resolved produce conflicts. Partial or structurally ambiguous
inventories produce an incomplete result. The comparison does not change Project
settings, perform writes, or contact GitHub.

This is bounded offline evidence over caller-provided snapshots: at most 500
fields and 500 options per field, with nonempty trimmed IDs, names and types up
to 256 characters. It does not prove that a live GitHub read was complete, that
writes were authorized, or that the snapshots are fresh. The caller must obtain
complete snapshots of the same Project and enforce approval and write boundaries.
