# Outline Row Retention Corpus v1

Versioned synthetic fixtures for offline evaluation of `detectScenarioExampleRowLoss` (`packages/evidence/src/scenario-example-row-loss.ts`).

## Scope

This corpus measures lost requirement coverage when a Gherkin `Scenario Outline` survives across two snapshots while individual `Examples` rows or requirement references change.

Outside this fixture:
- Raw Gherkin outline parsing
- Placeholder validation
- Network calls, CI execution, and external evaluation repositories
- Release thresholds

All expected labels in `corpus.json` are authored independently of the implementation.

## Case Labels

Each entry in `corpus.json` has a `classification` field:

- `determinate`: both inventories and expansions are complete and target correlation is unambiguous. `expected.status` is `"complete"`, and `expected.losses` lists every expected loss (or `[]` for clean cases). Precision and recall are scored strictly on determinate cases.
- `unknown`: loss confirmation is withheld because `inventoryComplete` is `false`, `expansionComplete` is `false`, or target correlation is ambiguous. `expected.status` is `"incomplete"` and `expected.losses` is `[]`. Unknown cases are reported separately and excluded from precision/recall denominators.

### Loss Record Fields

Each item in `expected.losses` checks exact equality on:

- `outlineKey`: stable outline identity within the feature file
- `examplesKey`: stable `Examples` block identity within the outline
- `exampleKey`: stable row identity within the `Examples` block
- `references`: exact sorted set of lost `{ kind, identifier }` requirement references
- `previousLocation`: prior `{ path, outlineLine, examplesLine, rowLine, scenario, examplesName? }` location
- `evidenceLevel`: attribution level (`"model_inferred"`)

## Cases

| Case ID | Classification | Expected losses | What it checks |
| --- | --- | --- | --- |
| `deleted-example-row` | `determinate` | 1 | One deleted row reported with prior location and lost reference. |
| `retained-row-partial-reference-loss` | `determinate` | 1 | One retained row losing only one of two references. |
| `identical-row-keys-separate-blocks` | `determinate` | 1 | Identical row keys under separate `Examples` blocks stay distinct. |
| `equivalent-reordered-shifted-lines` | `determinate` | 0 | Reordered blocks and rows with shifted line numbers produce no losses. |
| `incomplete-expansion-unknown` | `unknown` | 0 (`incomplete`) | `expansionComplete: false` withholds confirmed losses. |
| `incomplete-inventory-unknown` | `unknown` | 0 (`incomplete`) | `inventoryComplete: false` withholds confirmed losses. |
| `ambiguous-target-unknown` | `unknown` | 0 (`incomplete`) | Ambiguous target bindings withhold confirmed losses. |

## Scoring

- **Determinate cases**: scored one-to-one on the full normalized loss identity (case ID, outline/block/row keys, exact lost reference set, exact prior location, and `evidenceLevel`). Precision is `TP / (TP + FP)` and recall is `TP / (TP + FN)`.
- **Unknown cases**: checked for `status: "incomplete"` and `losses: []`, then counted and reported separately (`unknownCases`, `unknownMatched`, `unknownMismatched`).

## Local Vitest Command

From the repository root (1 worker):

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/outline-row-retention-corpus.test.ts
```
