# Preset timeout sensitivity

`presetTimeoutSensitivity` accepts the same trusted `{ receipt, configuration }`
inputs as `groupedReceiptReport`. It first uses the grouped report's receipt
validation, including configuration digest binding, evidence and completed metric
checks, and run identity conflict detection. Exact replay receipts count once.
The calculation is offline and does not call providers or change the pooled report.

Each pooled corpus and six-field agent, preset and model version group contains a
`byConfigurationDigest` breakdown. A digest identifies the complete validated
recorded configuration, including both timeout values. Every digest reports
completed run and case support, counts for each incomplete outcome, raw quality
counts, and precision, recall, blocking precision and false-block rate. A rate
with a zero denominator is `null`; incomplete runs do not enter completed quality
counts. A timeout-only digest is retained with zero completed support and null
quality rates.

Adding the subgroup's completed run and case counts and raw measure counts
reconstructs the pooled support and counts. Rates must be recomputed from the
summed counts; averaging subgroup rates is not equivalent when subgroup support
differs. The grouped report's representative configuration remains only a
representative and its pooled metrics remain unchanged.

This is descriptive sensitivity evidence from supplied receipts. Synthetic case
labels and recorded receipts do not establish production behavior, provider
execution, real timeout causality, or release suitability. There are no release
thresholds, live scoring, or CLI changes.
