# ARIA listbox active option check

Internal AccessFirst static check (`packages/evidence/src/aria-listbox-active-option.ts`)
for comparing bounded, caller-normalized listbox and combobox `aria-activedescendant`
observations across two revisions.

## What it checks

- Resolves `aria-activedescendant` targets within the same document and `treeScope`.
- Verifies target ownership in the expected `listbox` via explicit DOM `parentNodeId`
  membership and valid explicit `aria-owns` references, traversing nested `group`
  containers and stopping at nested `listbox` boundaries.
- Pairs stable widgets across `before` and `after` revisions by `widgetKey` and tracks
  popup reuse when multiple `combobox` controls reference the same `listbox` via
  `aria-controls` (or when the controlling widget set changes across revisions).
- Distinguishes definite defects:
  - `missing-target`
  - `moved-to-other-listbox`
  - `target-outside-listbox`
  - `hidden-option` (either the option itself or an ancestor group/listbox is `hidden`)
  - `ambiguous-id` (duplicate HTML `id` values in the same `treeScope`)
- Reports `unavailable` / `indeterminate` instead of guessing for `unknown-visibility`,
  `ownership-cycle`, `ownership-depth-exceeded`, `incomplete-document`, `missing-listbox`,
  `ambiguous-listbox`, `invalid-listbox-role`, `invalid-activedescendant`,
  `target-not-option`, and `unknown-target-role`.
- Does not require active focus (`aria-activedescendant`) to equal `aria-selected="true"`
  in a multiselect listbox (`aria-multiselectable="true"`).
- Reuses `mapAriaRuleEvidence` from `packages/evidence/src/aria-rule-evidence.ts` when
  caller-supplied execution provenance and rule mappings are provided, keeping evidence
  at `static_tool` (Tier 0).

## Run

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-listbox-active-option.test.ts --maxWorkers=1 --reporter=verbose
```

## Scope and limits

- This check is internal to `@ctr/evidence` and is not exported from `src/index.ts`.
- It evaluates only caller-normalized static DOM observations; keyboard execution,
  browser behavior, live DOM updates, and runtime verification are outside scope.
- It does not claim Tier 1/2/3 verification, sandbox tool execution, or WCAG conformance.
