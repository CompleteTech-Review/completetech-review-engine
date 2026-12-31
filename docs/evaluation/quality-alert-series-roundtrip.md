# From an acceptance drop to its agent trend

The [quality alerts preview](../architecture/preview-quality-alerts.md) accepts
an optional `series` prop. Pass the same observations to `QualityAlerts` as
`series` and to `AgentSeries` as `points`. Omitting `series` keeps the existing
examples. An explicit empty list disables trend links.

A trend link requires exactly one observation with the current agent, preset,
provider, model, revision and timestamp. If the match is missing or ambiguous,
the alert still shows its snapshots and [affected findings](../architecture/alert-finding-links.md).

## Synthetic example

`fixtures/evaluation/quality-alert-series-roundtrip-v1/fixture.json` contains one
tenant's synthetic input and the expected projections. Both revisions of
`ReviewModel` have three findings for the same agent, preset and provider.
Each snapshot has two decisions and one undetermined finding.

| Revision | October 1 precision | October 2 precision | Drop                 |
| -------- | ------------------- | ------------------- | -------------------- |
| rev-1    | 1/2                 | 1/2                 | 0 percentage points  |
| rev-2    | 2/2                 | 1/2                 | 50 percentage points |

On October 2, reopening `finding-2b` withdraws its acceptance and a thumbs down
changes `finding-2c` from undetermined to rejected. Only `rev-2` exceeds the
fixture's tolerance of 0.25 with a minimum of two decisions per snapshot.
Both current rows have identical counts, so the revision determines which row
the alert must reach.

The evaluation test runs [the detector](feedback-alerts.md) and
[the scorer](feedback-precision-series.md) on the same inputs and checks the
complete candidate and series against the stored values. The web test renders
those values separately, follows the generated fragment to a single row, and
checks both finding links from the alert and the agent section.

The web app has no dependency on the evaluation package. The thresholds apply
only to this test. Trusted feedback capture, authorized dashboard reads,
production alert policy and delivery remain outside the preview.
