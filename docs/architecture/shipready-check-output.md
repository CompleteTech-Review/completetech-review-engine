# ShipReady aggregate check output

The internal `createShipReadyCheckOutput({ decision, workflow }, binding, readers)`
helper in `@ctr/review` returns a validated `CheckRunOutput`. Supply trusted results
from `computeAgentDecision` and `deriveWorkflowState` for the same review as the
authorized pull request binding. The helper builds the [ShipReady summary](shipready-summary.md)
before any reads, then calls [the required-check explanation](shipready-check-explanation.md).
These projections validate their inputs and sanitize display fields once. The
renderer uses their labels only for display.

The title and summary show the computed workflow state. The summary keeps
`blocking` and `requiresHuman` alongside that state and reports required checks
separately. Passing checks can accompany an incomplete workflow. A missing
required check can accompany an approved workflow. Neither assessment changes
the other.

- The first lists show unresolved workflow blockers and confirmed missing or
  failed requirements. The workflow explanation follows, since policy precedence
  can leave some blockers out of the selected reasons.
- The detail field shows pending and uncertain checks, incomplete work, required
  and optional specialist outcomes, and passed checks. An empty specialist list
  means no results were supplied. Check entries retain integration and ruleset
  provenance even when display names coincide.
- A rejected reader or changed binding makes coverage unavailable. Only a
  complete, matching inventory can establish that a requirement is missing.
  An uncertain individual check can coexist with confirmed failures.

Each field reserves space for its headings and the summary reserves space for
both decisions. Short sections fit first. Longer sections share the remaining
space and each shortened section ends with `… [truncated]`. Lists keep whole
entries. Both fields pass through `boundCheckOutputText` at 65,535 Unicode code
points each. `BoundedCheckOutputSchema` validates the result, including the
255-code-point title limit.

## Offline integration

The test replaces only `check.output` on a `composeConsolidatedReview` artifact.
The composer still chooses the conclusion and enforces [COMMENT-only reviews](../adr/0003-approve-capability.md).
A recording writer exercises queue, start, [annotation delivery](aggregate-annotation-delivery.md)
and completion with the same bounded output. Run from the repository root with

```sh
pnpm --filter @ctr/review test test/shipready-check-output.test.ts --maxWorkers=1
```

This opt-in helper performs no writes. Callers must authorize readers, reject
partial inventories and bind policy results to the current review. Revalidation
cannot guarantee an atomic snapshot. Worker integration, live installation
permissions, GitHub rendering and delivery recovery remain unverified. To roll
back, keep the original composer output.
