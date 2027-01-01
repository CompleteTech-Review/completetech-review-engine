# Case-insensitive pull-request measurement identity

`presetPrMeasurementOverlap` reconciles cost and verified first-review latency
against the unique mapped pull-request roster for each corpus and versioned
agent, preset and model group. Repository identity is case-insensitive and uses
the lowercase repository name plus the pull-request number, matching cost
accounting and the latency report. Output repository names use this lowercase
form and rows sort by repository and pull-request number.

A pull request has measured cost only when every case mapped to it in that group
has a cost observation. A zero-valued observation counts as measured. Latency is
measured when at least one mapped case has a verified publication; that evidence
is tied to its own run and head. The `both`, `costOnly`, `latencyOnly` and
`neither` counts partition the unique mapped pull-request roster, including
when repository spellings differ across runs.

Mapping validation remains delegated to the cost and latency evidence reports.
In particular, padded repository names are rejected by latency mapping
validation, and incomplete cost mappings retain the existing missing-mapping
coverage diagnostics. The report stays offline and keeps its existing shape.
