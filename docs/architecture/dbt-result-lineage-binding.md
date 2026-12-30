# DataSteward dbt result lineage binding

`assessDataStewardDbtResultLineage` is an internal offline projection for trusted,
normalized dbt test results. A result can support a finding only when a separate
association names that exact finding, test unique ID and model unique ID, and the
complete supplied manifest inventory confirms that the test node depends on that
model node. Test display names are returned for explanation only; they never
establish identity. Two tests with the same display name remain distinct.

Only a failed result with one confirmed model dependency is forwarded to
`assessDataStewardCi` as reproduced Tier 1 test evidence. Passing results remain
passed. A mismatched independent association is unrelated, absent test/model
lineage or an incomplete manifest is reported as unavailable, and multiple model
dependencies are ambiguous. Empty complete input says no dbt CI evidence is
available; incomplete result coverage or manifest inventory says availability is
unknown. Stale review heads are rejected. Inputs are strict bounded summaries and
cannot contain SQL, sample rows or additional payload fields.

The helper does not execute dbt, parse SQL, authenticate CI provenance, prove
current-head freshness, establish result completeness, or create the independent
finding association. Its caller owns those checks and must supply the manifest
inventory from the same revision. It is not exported from the package entrypoint
and makes no external service calls.
