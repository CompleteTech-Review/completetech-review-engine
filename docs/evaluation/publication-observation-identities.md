# Verified publication observation identities

`firstReviewPresetEvidence` accepts publication observations only when `receiptId` is
a nonempty string with no leading or trailing whitespace. Whitespace inside an ID is
preserved. Blank, padded, numeric, and structured JSON values are invalid evidence,
even when another retry for the same admission has a valid ID.

Publication deduplication remains scoped to the complete binding of run, case, corpus,
configuration, and head, together with the receipt ID. An exact retry with the same
publication time is harmless. Reusing that scoped ID with a different time is a
conflict. Distinct cases retain independent publication identities and their own
earliest verified publication times.

These checks validate caller-supplied offline observations. They do not infer a
publication, contact GitHub, or change the observation cutoff.
