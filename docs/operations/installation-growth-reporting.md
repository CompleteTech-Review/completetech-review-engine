# Installation growth reporting (offline preparation)

Refs #859 · `CTR-E22-F02-T01` · trace: `CTR-REQ-013`, Spec v1.2 §22.

This command prepares an installation report toward the issue's target of **100**.
It does not determine current Marketplace policy or listing eligibility. No real
installation observations or weekly reporting evidence are supplied here. Both
acceptance criteria in #859 remain open pending authoritative observations and
owner review. The checked-in fixture is **synthetic**, and its output is never
evidence of actual growth.

## Metric and authoritative input

Before collecting data, an authorized owner must verify and record the definition
of an installation used for this milestone against the applicable listing
requirements. A proposed metric is the aggregate number of currently active GitHub
App installations at a consistent UTC weekly cutoff. The owner must decide how
suspended, uninstalled, test, personal and organization installations are treated,
and whether the milestone uses this same metric. Keep that definition consistent
across observations; start a new series if it changes. Do not substitute cumulative
install events, repositories, users, billing accounts, paid subscriptions or
Marketplace purchases for the chosen installation metric.

An authorized owner supplies only dated aggregate counts from an authoritative
administrative source they are permitted to inspect. Verify complete source
coverage and reconciliation before recording each count. Keep source provenance,
extraction time, metric version and reviewer confirmation in an approved evidence
record without installation IDs, account names, tokens, customer information or
private infrastructure details. The script neither fetches nor verifies the source.
An input marked `observed` is an owner's assertion, not automatic validation.

Collect at the same cutoff every seven days, and use that snapshot's UTC calendar
date. Use a source refreshed for the cutoff and report within seven calendar days
of the latest snapshot; the script flags older snapshots as stale and suppresses
their forward projection. It cannot detect delayed or incomplete upstream data.
Do not relabel a historical count with today's date. Missing snapshots remain gaps;
do not interpolate, backfill invented counts or convert a live count into a past
observation.

## Strict aggregate schema

The UTF-8 JSON root contains exactly `kind` (`observed` or `synthetic`) and
`observations`. Each observation contains exactly `date` (`YYYY-MM-DD`) and `count`
(an integer, excluding booleans). No metadata, free text, identifiers or other fields
are accepted. The synthetic example is
[`fixtures/installation-growth/synthetic-weekly.json`](../../fixtures/installation-growth/synthetic-weekly.json).

Dates must be real calendar dates from `2000-01-01` through `2099-12-31`, no later
than the required `--as-of` report date. Counts must be between zero and 1,000,000.
These are defensive tool bounds, not policy limits. Input is bounded to 1 MiB and
1–5,200 observations. Duplicate dates or JSON keys, non-finite numbers, empty
series and extra fields are errors. Observations are sorted by date; input order
does not affect output. Invalid input returns exit code 2 with no report output
and no output-file creation. Errors omit supplied data and paths.

## Manual weekly procedure

1. Verify the metric, current source freshness and the dated aggregate snapshot.
   Add that aggregate to the owner-maintained input outside the repository, with
   `kind` set to `observed`. Retain earlier snapshots and record any corrections
   with their provenance in the approved evidence record.
2. Run the command locally, substituting the actual snapshot input and report date:

   ```bash
   python3 scripts/report_installation_growth.py /approved/location/weekly-aggregates.json \
     --as-of YYYY-MM-DD
   ```

   The command uses no implicit clock, credentials, network, scheduler or external
   service. Its default output is JSON on stdout and creates no repository files.
   To record output explicitly, add
   `--output /approved/location/installation-report-YYYY-MM-DD.json` using a new
   filename. Existing files are never overwritten; parent directories must exist.
   Avoid shell redirection when validating input, because the shell can create an
   empty file before the command rejects it. File permissions follow local policy
   and the current umask.

3. Review the latest count and date, freshness, interval deltas, gaps and projection
   status. Pair the report with its source provenance, command, tool commit and
   reviewer confirmation in the approved evidence record. Review that record for
   aggregate-only content before sharing under the existing human approval process.
   This runbook does not send, publish or schedule reports.
4. Repeat weekly. A local report alone does not prove that the installation count
   was reported to the responsible audience each week; retain reviewed reporting
   evidence separately. Keep #859 open until its owner verifies both criteria.

A reproducible **synthetic-only** demonstration (no real counts):

```bash
python3 scripts/report_installation_growth.py fixtures/installation-growth/synthetic-weekly.json \
  --as-of 2026-11-02
```

This example reports a synthetic latest count of 70 on `2026-11-02`, a synthetic
rate of 10 per week and a conditional synthetic date of `2026-11-23`. Every report
carries its `kind` and an evidence notice. Never relabel the fixture as observed.

## Projection and interpretation

Every adjacent pair reports calendar days and net count change. Exactly seven days
is `weekly`; a larger multiple of seven is `gap`; other intervals are `irregular`.
`expected_weekly_points_between` counts seven-day cutoff points strictly between
the pair, anchored to the earlier date. An irregular interval shorter than seven
days can therefore have zero missing points. Net changes across gaps are interval
changes, not observed changes for each missing week. No missing counts are invented.

The trend window is the latest **up to five observations**, requiring at least
three samples spanning at least 14 calendar days. The net daily rate is
`(latest_count - window_first_count) / elapsed_days`. The displayed weekly rate is
that rate times seven, rounded to six decimal places. Projection arithmetic uses
the exact integer ratio, not the rounded display rate. With a positive net rate
and a strictly increasing latest interval, projected days from the latest snapshot
are `ceil((100 - latest_count) * elapsed_days / net_change)`. The date is based on
the latest observed date, not the report date.

The projection assumes that net daily growth continues unchanged, including churn.
It is a scenario estimate with no uncertainty interval, causal model or guarantee.
Irregular or missing snapshots are visible but may still contribute elapsed days
to the trend; a long gap can make the trend less representative. Flat or negative
overall growth, a flat or declining latest interval, insufficient samples, stale
data or a projected date beyond `2099-12-31` produce an explicit status and no
projected date. Earlier declines within a positive overall window remain part of
the net rate. Always inspect the intervals before relying on a projection.

If the latest count is at least 100, status is `already_observed_at_target`, without
a forward date. `first_observed_at_target` is the first qualifying snapshot in the
supplied series, not proof of the exact crossing date or sustained eligibility. A
later decline below 100 resumes the ordinary projection rules. Freshness is reported
even for an already-reached snapshot.

## Remaining unblock action

The milestone owner must confirm the metric and authoritative aggregate source,
supply actual dated weekly snapshots with freshness and provenance, review and
record actual weekly reporting evidence, and review either a supported conditional
threshold date or an actual qualifying observation. If growth is insufficient,
collect further snapshots and record that no supported date is available; do not
invent a date to satisfy the criterion. No credentials, live API calls, scheduled
posts or external delivery are authorized or required by this preparatory change.
The owner then decides whether the real evidence satisfies #859 and the M7 exit
gate it informs.
