# Additive router acceptance

<!-- ctr-key: CTR-E07-F05-T02 -->

The additive router keeps every reviewer selected by the area table, matching
conditions, and repository policy. An accepted proposal can add eligible
reviewers or raise depth. The returned routing record captures the proposal's
justification alongside the resulting selection. [Issue #351](https://github.com/CompleteTech-Review/completetech-review-engine/issues/351),
[Routing floor](routing-floor.md)

The local draft exposes `evaluateAdditiveRouter` through
`@ctr/core/additive-router` for offline synthetic validation. It takes the
existing `RoutingFloorInput`, a nonnegative safe integer `floorDepth`, and the
caller's `eligibleAgentKeys`. An optional proposal supplies a nonblank
`justification` and may include `additionalAgents` as nonempty string IDs and
`depth` as a nonnegative safe integer.

The record contains `tableVersion`, `mandatoryAgents`, `selectedAgents`,
`depth`, and `justification`. For an accepted proposal, the record sorts and
deduplicates the union of the floor and eligible additions, uses the greater
of the floor and proposed depths, and keeps the trimmed justification. For an
absent or invalid proposal, the record keeps the floor selection and depth
with a `null` justification.

## Synthetic fixture

A change to `docs/formatting.md` selects `doc-smith` from the area table,
`handbook-editor` from a matching condition, and `style-guide-reviewer` from
policy. The draft's fixture starts at depth `2` with `heading-editor` and
`word-wrap-editor` eligible as additions. A proposal at depth `4` containing
both eligible editors, a duplicate, and the ineligible `example-editor` selects
`doc-smith`, `handbook-editor`, `heading-editor`, `style-guide-reviewer`, and
`word-wrap-editor`. The record retains the three floor agents in
`mandatoryAgents`, sets depth to `4`, and stores the trimmed justification
`Check headings and line wrapping.`

A proposal at depth `0` with no additions keeps all three mandatory agents
and depth `2` while recording its justification.

The decision record is returned data. [Per-run presentation and persistence](https://github.com/CompleteTech-Review/completetech-review-engine/issues/352)
