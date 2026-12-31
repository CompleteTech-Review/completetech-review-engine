# Combined preset metric identity isolation

`packages/evaluation/test/preset-metric-version-isolation.test.ts` exercises
`combinedPresetMetricsReport` with local synthetic receipts. The fixture keeps the
agent, preset, and model display names the same. It creates separate groups by
changing only the agent version, preset version, model version, or corpus digest,
one at a time. Group sizes range from two through six cases, and case labels,
finding counts, and costs differ so an accidental sibling join changes visible
denominators or totals.

The test independently checks combined groups against reports made from each
group's inputs alone. It also calculates precision and recall inputs, case counts,
and cost totals from the fixture values. Only the first group has an incomplete
run, one absent cost observation, and one missing admission. That group therefore
has incomplete cost coverage and a single first-review sample; every other group
retains complete cost coverage and its own case count. Reversing the evaluation,
mapping, observation, admission, and publication order produces the same report.

This establishes offline grouping and evidence isolation for the listed identity
dimensions, including denominators and measurements, using caller-provided
synthetic data. It does not establish external evidence authenticity, production
costs, live publication timing, or any quality target. Runtime behavior is
unchanged.
