# Retention and deletion path coverage

`assessRetentionPathCoverage` compares a caller-provided inventory of classified assets requiring deletion with normalized retention declaration and deletion path observations. Correlation uses the exact repository, revision and asset tuple. Short names never join records across repositories or revisions. Records outside the inventory do not create coverage results.

Retention declarations and deletion paths are reported independently. A single distinct observation is `observed`; repeated copies of the same observation are deduplicated. Conflicting distinct values are `unknown`. An absent observation is `missing` only when the caller marks inventory discovery complete; otherwise it is `unknown`. Completeness is an assertion supplied by the caller and is not verified here.

Results carry only safe source coordinates and `model_inferred` evidence. Input counts and identifier forms are bounded, and malformed data raises a generic error without including supplied values. This is an internal offline comparison: it does not select retention periods, process real records, activate a sandbox, or perform deletion. It does not establish that a declared policy or observed path is effective.
