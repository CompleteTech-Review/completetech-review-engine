# Preset repeat review costs

`presetRepeatReviewCosts` is a local companion to `baselineCostEvidenceReport`.
It uses the same completed receipt mappings, exact preset checks, repository and
pull request identities, observation validation, unique review run IDs, and
complete coverage requirement. Groups remain separated by corpus digest, agent
and version, preset and version, and model and version.

Within each complete group, observations are partitioned by the
case-insensitive repository plus pull request number used by the baseline cost
calculator. The first bucket contains every observed run whose completion instant
is earliest for that PR. Later instants go in the subsequent bucket. Equal instants
are kept together; each tie is listed with its repository, PR number, timestamp,
and sorted review run IDs. The first and subsequent buckets each report run count
and actual ledger micros. Checked safe integer addition is used for their totals,
and their sum must equal the existing group's total actual micros.

The observed window is exactly the set of completed cost observations supplied to
the function. The function does not infer an observation window from evaluation
receipt times, limit observations to a calendar period, or treat absent reviews as
zero cost. An incomplete group has `complete: false`, null buckets, and no
reconciliation total.

For a synthetic single PR with three observations at 10:00, 10:00, and 11:00 UTC
costing 12, 18, and 7 micros, respectively, the first bucket is 2 runs / 30
micros, the subsequent bucket is 1 run / 7 micros, and the tie lists the first
two run IDs. The buckets reconcile to 37 micros. With only the 10:00 observation
supplied, the result contains one first run / 12 micros and no subsequent runs;
the function makes no claim about reviews outside that supplied window.

This report is offline synthetic or caller-supplied evidence. It does not change
the baseline format, evaluation gates, or external reports, and it does not
authenticate evidence or establish production spend.
