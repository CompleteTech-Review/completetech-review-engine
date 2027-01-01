# Default Project view preservation

`planProjectAdditions` proposes the six names in `VIEW_NAMES` only when they are
absent from its complete Project inventory. After an approved caller applies
those proposals, `verifyDefaultViewPreservation` compares the complete before and
after view inventories for the same Project. It matches existing views by ID,
checks that their names remain the same, and checks bounded JSON settings after
sorting object keys. Reordered object fields, explicit nulls and unrelated added
views do not affect the comparison; array order remains significant. Settings
must contain supported JSON values and dense arrays, and their serialized UTF-8
encoding must fit the byte budget. Reordered pages do not affect the comparison.

The verifier reports replacements under the same name, renames, disappeared
views, changed settings and missing proposed views. It returns only discrepancy
kind, view ID and/or name; it never includes settings values. Missing,
unsupported, sparse or over-limit settings are unverified and cannot establish
preservation. Partial or ambiguous inventories return an incomplete result.
The verifier does not invent layout defaults, alter views, perform writes or
call GitHub.

This is an offline comparison over caller-provided snapshots. It does not prove
that a live GitHub Project was read completely or that a write was authorized;
the caller must obtain complete snapshots of the same Project and enforce its
own approval and write boundaries.
