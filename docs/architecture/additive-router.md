# Proposed acceptance for the additive router

<!-- ctr-key: CTR-E07-F05-T02 -->

Open issue #351 proposes that the selected agents include every agent in the
deterministic floor. The proposed router may add eligible agents or raise
depth, and its record should capture the proposal's justification. [Issue #351](https://github.com/CompleteTech-Review/completetech-review-engine/issues/351)

## Deterministic floor on main

On `main`, `@ctr/core` exports `evaluateRoutingFloor`. It returns
`tableVersion` and a sorted, deduplicated `mandatoryAgents` list drawn from
the area table, matching conditions, and effective policy. [Routing floor v1](routing-floor.md)

## Draft API

Draft commit `d4ce2b8c2371d4a8808ba5a50e483669745c90ea` exposes
`evaluateAdditiveRouter` through `@ctr/core/additive-router` for local
synthetic validation. The draft takes the existing `RoutingFloorInput`,
a nonnegative safe integer `floorDepth`, and the caller's
`eligibleAgentKeys`. [Pinned draft implementation](https://github.com/CompleteTech-Review/completetech-review-engine/blob/d4ce2b8c2371d4a8808ba5a50e483669745c90ea/packages/core/src/additive-router.ts)

A valid draft proposal requires a nonblank `justification` and accepts
`additionalAgents` and `depth` as optional fields. Agent keys are nonempty
strings and proposed depth is a nonnegative safe integer.

The draft record contains `tableVersion`, `mandatoryAgents`, `selectedAgents`,
`depth`, and `justification`. A valid proposal adds only eligible agents to
the floor, sorts and deduplicates the selection, uses the greater of the
floor and any proposed depth, and keeps the trimmed justification. An absent
or invalid proposal keeps the floor selection and depth with a `null`
justification.

## Synthetic examples from the draft

The `docs/formatting.md` fixture selects `doc-smith` from the area table,
`handbook-editor` from a matching condition, and `style-guide-reviewer`
from policy. The floor depth is `2`. The eligible keys are `doc-smith`,
`heading-editor`, and `word-wrap-editor`.

A depth-`4` proposal includes both eligible editors, a repeat of
`heading-editor`, the already-required `doc-smith`, and the ineligible
`example-editor`. The draft selects `doc-smith`, `handbook-editor`,
`heading-editor`, `style-guide-reviewer`, and `word-wrap-editor`. It
retains the three floor agents in `mandatoryAgents`, sets depth to `4`,
and records `Check headings and line wrapping.` as the trimmed
justification.

A depth-`0` proposal with no additions retains the three floor agents
and depth `2` while recording `Use the existing editors.` [Pinned synthetic fixture](https://github.com/CompleteTech-Review/completetech-review-engine/blob/d4ce2b8c2371d4a8808ba5a50e483669745c90ea/packages/review/test/additive-router-public-api.test.ts)

## Related work

- Issue #352 tracks the full per-run record, its persistence, and display
  in the PR review view. [Issue #352](https://github.com/CompleteTech-Review/completetech-review-engine/issues/352),
  [Offline routing decision checks](routing-decision-record.md)
- Issue #353 tracks generative coverage in CI for preserving the floor
  and mandatory agents. [Issue #353](https://github.com/CompleteTech-Review/completetech-review-engine/issues/353)
