# Synthetic Fast workflow example

The [Fast example](../examples/workflow-fast-v1.json) illustrates the issue's
router → small targeted review sequence for a low-risk, concise diff. It uses the
[workflow document v1 contract](workflow-document.md): a pull request trigger
leads to routing, one specialist agent stage, and one finish depending on that
stage. The fixture's `fixture-fast` workflow version 1 and routing preset key,
`fixture-specialist` agent key and manifest version `1.0.0` are synthetic,
pinned identities, not registered production resources. The specialist has a
30,000 ms timeout and a 100,000 micro-USD per-node cost ceiling; these are
illustrative limits, not recommended production budgets.

The existing `WorkflowDocumentSchema` checks structure and graph semantics; the
example test also checks the exact sequence and limits. The schema already
required one finish, valid dependencies, and bounded specialist work before this
example. Validation does not resolve a preset or agent, execute a review, enforce
limits, or determine suitability for a particular diff. The graph contains no
publisher, and reaching finish establishes no publication result or approval.

Before any operational use, an operator must select and resolve an actual preset
and immutable specialist manifest, their model/provider and execution references,
set and enforce appropriate per-node and run/organization limits, and verify
admission, routing and mandatory policy requirements. In particular, the single
fixture specialist does not establish that mandatory disciplines are satisfied;
[ADR 0001](../adr/0001-launch-market.md) preserves mandatory work and inherited
policy. An implementation must also supply execution semantics and verify outcomes
and publication separately. This sample registers nothing and is not an executable
preset. The original specification is unavailable, so no section-by-section parity
is claimed; the corpus smoke set has not been run.
