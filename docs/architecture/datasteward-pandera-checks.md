# DataSteward Pandera check summaries

`assessDataStewardPanderaChecks` projects trusted normalized Pandera validation
summaries into the existing `assessDataStewardCi` assessment. Each check is
identified by the exact dataset ID, schema revision, dataframe or column scope,
and check ID. A failure raises evidence only when a separate attribution repeats
that exact tuple and names the assessed finding. Reusing a check name on another
column therefore cannot transfer attribution.

The adapter accepts bounded check summaries with status and a nonnegative integer
failure count. It never accepts individual records or failure values. Failed
checks with a positive count can be confirmed; passing checks remain passed, and
schema loading errors, skipped checks and unknown statuses remain inconclusive.
Contradictory observations for the same tuple and inconsistent failed or passed
counts are rejected as a whole. Different schema revisions or attribution tuples
do not support the finding.

The caller must authenticate the validation source, establish current-head
freshness, verify the dataset and schema identity, determine completeness, and
correlate each check independently to the finding. The existing DataSteward
assessment enforces exact installation, repository and head scope, rejects stale
or wrong-repository requests, and provides the empty-evidence wording for both
the card and summary. The adapter does not ingest Pandera reports, access GitHub,
or change evidence policy.
