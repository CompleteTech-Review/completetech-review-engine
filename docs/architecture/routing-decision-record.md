# Offline routing decision checks

<!-- ctr-key: CTR-E07-F05-T03 -->

The `@ctr/core` package exposes three checks for the parts of a routing decision:

| Entry point                                     | What it checks                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `buildRoutingDecision`, `RoutingDecisionSchema` | Normalized risk and change context, mandatory condition verdicts, and their reasons                 |
| `evaluateRoutingFloor`                          | The versioned union of area selections, matching conditions, and effective policy requirements      |
| `validateFusionIsolation`                       | Whether a proposed group complies with member and isolation rules given the complete mandatory list |

`CompleteRoutingRecordSchema` checks a finalized record supplied by a trusted
caller. It requires risk, a nonblank justification, a nonblank tier for every
selected agent, and an explicit fusion group list (empty when there is no fusion).
It also enforces the passive record's mandatory selection and fusion isolation
rules. It does not select tiers or groups, establish provenance, authorize a
caller, or persist a record. Existing passive records may omit this metadata and
continue to use `PassiveRoutingRecordSchema`; they are not necessarily complete.

The production worker does not yet execute this router or require this contract.
The model stage is opt-in and may record only the passive shape. Integrating a
trusted source of actual risk, tier assignments and fusion groups into every run,
and enforcing durable recording before review execution, remains open. The owner
must supply or approve the production routing and execution integration; deployed
PR-view authorization and end-to-end evidence also remain open.

## Run the handbook fixture

From the repository root with dependencies installed, build Core and run the
example through the package root. The example uses an invented documentation edit.

```sh
pnpm --filter @ctr/core build
(
  cd packages/core
  node --input-type=module <<'JS'
import {
  buildRoutingDecision,
  classifyChangedAreas,
  evaluateRoutingFloor,
  RoutingDecisionSchema,
  validateFusionIsolation,
} from '@ctr/core';

const context = { changedPaths: ['docs/formatting.md'], labels: ['copy-edit'], risk: 'low' };
const conditions = {
  'handbook-editor': { labels: ['copy-edit'] },
  'index-reader': { paths: ['docs/index.md'] },
};
const policy = { mandatoryAgents: ['house-style'] };

const serialized = JSON.stringify(buildRoutingDecision(conditions, context, policy));
const conditionDecision = RoutingDecisionSchema.parse(JSON.parse(serialized));
const { changedPaths, ...floorContext } = context;
const routingFloor = evaluateRoutingFloor({
  classification: classifyChangedAreas(changedPaths),
  context: floorContext,
  conditions,
  policy,
});
const proposedGroup = validateFusionIsolation(
  ['index-reader', 'copy-desk'],
  routingFloor.mandatoryAgents,
);
console.log(JSON.stringify({ conditionDecision, routingFloor, proposedGroup }, null, 2));
JS
)
```

The condition decision records `low` risk and marks `handbook-editor` mandatory
with the reason `label:copy-edit`. Floor version `ctr-routing-floor-v1` requires
`doc-smith`, `handbook-editor`, and `house-style`. The example fusion check allows
the proposed pair and preserves its order. Substituting `house-style` for
`index-reader` yields `mandatory-agent`.

The serialized shape check applies to the condition decision. Use the computed
[routing floor](routing-floor.md) for the required-agent list and pass that full list
to the fusion check. The synthetic regression tests run with
`pnpm --filter @ctr/core test routing-decision-record.test.ts`.

[#352](https://github.com/CompleteTech-Review/completetech-review-engine/issues/352)
tracks the full per-run record, including final selections and model tier aliases,
routing justification, persistence for every review run, and display on the PR review view.
