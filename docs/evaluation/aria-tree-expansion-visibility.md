# ARIA tree expansion visibility evaluation v1

`compareAriaTreeExpansionVisibility` in
`packages/evidence/src/aria-tree-expansion-visibility.ts` is an internal offline
static comparator for normalized before/after ARIA tree and treeitem
observations. It reports a retained expanded ancestor `treeitem` whose
previously exposed child `treeitem` is now hidden by an intervening `group`,
tracing the first hiding `group` along the ownership path and citing the
treeitem, child, and hiding-group source locations with caller-supplied WCAG
mappings in the shared `static_tool` (tier 0) diagnostic format.

## Corpus coverage

The synthetic fixture
`fixtures/evaluation/aria-tree-expansion-visibility-v1/corpus.json` contains
eight independently labeled cases (three definite defect cases, two clean cases,
and three unknown/inconclusive cases):

- `nested-tree-first-hiding-group` (defect): multi-level nested tree with
  visible outer group and two nested hidden groups; verifies tracing the first
  hiding group (`group-api-inner`) rather than the deeper group.
- `one-hidden-sibling` (defect with clean sibling): one expanded `treeitem`
  owning a visible sibling group and a hidden sibling group; flags only the
  hidden sibling.
- `collapsed-intermediate-treeitem` (clean): four-level tree where an
  intermediate `treeitem` becomes collapsed (`expanded: "false"`) while an inner
  `treeitem` retains `expanded: "true"` and descendant groups are hidden;
  excluded as a legitimate collapsed branch.
- `child-moved-to-another-parent` (clean): previously exposed child moved from
  one expanded parent `treeitem` to another parent whose group is hidden;
  excluded because the child moved to another parent.
- `multiple-trees-repeated-local-ids` (defect + clean tree): two trees in the
  same document and tree scope sharing identical local node identifiers
  (`root`, `item-parent`, `group-children`, `item-child`); flags only the
  affected tree with its exact source coordinates.
- `ownership-ambiguity-unknown` (unknown): retained child with ambiguous
  multiple owners (`group-a`, `group-b`); returns `inconclusive` with no
  definite defect.
- `incomplete-visibility-chain-unknown` (unknown): outer intervening group has
  `visibility: "unknown"` ahead of a hidden inner group; returns `inconclusive`
  because the visibility chain is incomplete.
- `unknown-expanded-state-unknown` (unknown): ancestor `treeitem` has
  `expanded: "unknown"` while its child group is hidden; returns `inconclusive`.

## Replay command

Run from the repository root with Node 24 and pnpm dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-tree-expansion-visibility.test.ts --maxWorkers=1 --reporter=verbose
```

## Measured local scores

Definite defect scoring matches full witnesses one to one (`rule`, `mapping`,
`findingType`, `wcag`, `document`, `treeScope`, `treeId`, `treeitemId`,
`childId`, `hidingGroupId`, `location`, `treeitemLocation`, `childLocation`,
`hidingGroupLocation`, `evidenceLevel`, and `evidence`). Unknown/inconclusive
paths are verified separately and excluded from the precision and recall
denominators.

- Definite defects: 3 true positives, 0 extras, 0 misses (precision `1.00`, recall
  `1.00`) across 3 defect cases and 2 clean cases (plus clean siblings and
  clean peer trees within the defect cases).
- Unknown paths: 3 inconclusive outcomes (ownership ambiguity, incomplete
  visibility chain, unknown expanded state), 0 definite diagnostics emitted.
- Witness-mutation check: changing `hidingGroupId` on one diagnostic while
  preserving total count yields 2 true positives, 1 extra, and 1 miss
  (precision `2/3`, recall `2/3`).

## Bounds and limits

- Comparison bounds enforced on normalized inputs: at most 200 trees per
  snapshot, 1,000 nodes per tree, 2,000 total nodes per snapshot, 16 owners per
  node, ownership path depth 128, and 1,000,000 total string characters across
  both snapshots. Inputs are validated without mutation.
- Static-tool ceiling only: the helper executes no browser, DOM, CSS engine,
  linter, or screen reader, and does not infer screen reader behavior or WCAG
  conformance.
- Callers remain responsible for authenticated tool execution provenance,
  complete and accurate ownership/visibility/expansion normalization, and
  reviewed WCAG rule mappings.
- Local synthetic replay only: these results do not modify external evaluation
  corpora, runtime exports, AccessFirst release floors, or CI regression gates.
