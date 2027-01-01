# AccessFirst ARIA description text loss corpus v1

`compareAriaDescriptionTextLoss` in `packages/evidence/src/aria-description-text-loss.ts`
compares stable elements within the same document across two bounded, caller-normalized
static snapshots to detect description text lost when a retained `aria-describedby`
target's normalized text becomes empty. Existing reference resolution
(`inspectAriaRelationshipTargets`) and ordering checks can continue passing when
referenced IDs remain uniquely present even though all useful description text disappears.

## Comparison semantics and bounds

- Elements are paired by stable `(documentId, elementId)` within the same `treeScope` and
  document; identical element or target IDs in different documents or tree scopes remain
  isolated.
- Caller-supplied resolved text contributions are whitespace-normalized only to classify
  `'nonempty'` versus `'empty'`; raw and normalized description strings are discarded
  during indexing and never copied into findings, diagnostics, or unknowns.
- Effective description resolution follows explicit `sourcePrecedence` (defaulting to
  `['aria-describedby', 'aria-description', 'title']`, with optional `'native-description'`;
  `'aria-describedby'` must appear in the precedence list).
- A finding is emitted only when the effective description transitions from `'nonempty'`
  (won by `aria-describedby`) to `'empty'` and at least one retained `aria-describedby`
  target transitions from nonempty to empty. Each finding records owner before/after
  locations, contributing target before/after locations, and mapped Tier 0 `static_tool`
  evidence via `mapAriaRuleEvidence`.
- Bounds per snapshot: at most 200 documents, 1,000 elements, 2,000 targets, 64
  `aria-describedby` references per element, 16 fallback sources per element, 16,384
  characters per text value, and 1,000,000 total text characters. Sparse arrays, path
  traversal locations, control characters, duplicate document or element IDs, and malformed
  provenance or rule mappings are rejected.

## Local corpus and exact-witness scoring

The synthetic cases in `fixtures/evaluation/aria-description-text-loss-v1/corpus.json`
replay `compareAriaDescriptionTextLoss` against independently written clean, defect, and
unknown labels covering:

- Retained targets cleared to empty or whitespace-only text, including moved elements and
  targets.
- Multiple `aria-describedby` targets where all contributors empty (defect) versus where a
  surviving contributor remains nonempty (clean).
- Whitespace-only reformatting of nonempty text and empty-to-empty transitions (clean).
- Valid fallback descriptions via `aria-description` and `title` (clean), and explicit
  source precedence excluding `title` (defect).
- Hidden referenced text explicitly supplied as effective, both retained (clean) and
  emptied (defect).
- Document and tree-scope isolation with identical IDs across scopes and documents.
- Duplicate target IDs, incomplete target or fallback or attribute resolution, and
  incomplete documents kept separate as unknowns.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-description-text-loss.test.ts --maxWorkers=1 --reporter=verbose
```

Scoring matches definite-defect witnesses one to one on full canonical witness equality
(rule, status, document, tree scope, element ID, owner before/after locations, reference
IDs, contributing target before/after locations, mapping, finding type, WCAG criteria, and
`static_tool` Tier 0 evidence). Unknowns are scored separately and never enter the
definite-defect precision or recall denominator.

Measured local corpus results:

- Clean cases: 4 (0 findings, 0 unknowns)
- Defect cases: 5 (5 true positives, 0 extras, 0 misses; fixture precision 1.00, recall 1.00)
- Unknown cases: 2 (5 exact unknown witnesses, 0 findings; excluded from precision/recall)
- Negative witness-mutation checks: changing either the owner `afterLocation` or a
  contributing target `afterLocation` while preserving finding count yields 0 true
  positives, 1 extra, and 1 miss (precision 0.00, recall 0.00 on that case).

## Limits

- These results measure only this local normalized synthetic corpus. They do not establish
  real-repository accuracy, external `completetech-review-evals` coverage, or an
  AccessFirst release floor (quality floors require an owner ADR decision).
- The comparator executes no browser, DOM, CSS visibility layout engine, or external
  accessibility tool, and performs no accessible name computation (callers remain
  responsible for static extraction, valid fallback eligibility, hidden-target
  effectiveness, execution provenance, and WCAG mapping authority).
- The module stays internal to `packages/evidence/src/` and is not added to runtime package
  exports.
