# ArchUnit rule inventory

`assessArchUnitRuleInventory` in
`packages/evidence/src/archunit-rule-inventory.ts` checks whether each expected
ArchUnit rule execution ran within its declared module, even when every expected
module uploaded a report. It is an internal helper and is not re-exported from
`@ctr/evidence`.

## Inputs and reuse

- `scope`, `complete`, `reports`, `expectedModule`, and `rule` reuse
  `assessArchUnitModuleEvidence` directly, keeping finding promotion subject to
  existing scope, provenance, artifact uniqueness, test-case count, and
  unambiguous failure checks.
- `expectedRules` is an independently authorized array of
  `{ module, classname, name }` triples supplied by the caller. Duplicate
  triples, invalid identifiers, blank rule fields, and inventories above 2,000
  entries throw `NormalizationError`.

## Classification

When `complete` is `false`, `inventoryState` is `'unknown'` and all four rule
buckets are empty. When `complete` is `true` and `expectedRules` is empty,
`inventoryState` is `'empty'`. These two states are never conflated.

For a complete snapshot with expected rules (`inventoryState: 'evaluated'`),
each expected `(module, classname, name)` triple is matched strictly against
test cases in reports attributed to the same `module`. A matching rule in
another module cannot satisfy the expectation, and unrelated suites or test
cases are ignored.

| Bucket      | Condition                                                                    | Exposed fields                                                         |
| ----------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `observed`  | Exactly one match with status `passed`, `failed`, or `error`                 | `module`, `classname`, `name`, `status`, `artifactId`                  |
| `skipped`   | Exactly one match with status `skipped`                                      | `module`, `classname`, `name`, `status`, `artifactId`                  |
| `missing`   | Zero matches in the declared module (including when no CI reports exist)     | `module`, `classname`, `name`                                          |
| `ambiguous` | Two or more matches in the declared module (conflicting or repeated entries) | `module`, `classname`, `name`, `matchCount`, `artifactIds`, `statuses` |

No raw report messages or XML are exposed in the output. Java is never compiled
or executed.

## Boundaries

Run the Vitest suite from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/archunit-rule-inventory.test.ts --maxWorkers=1
```

This helper is offline only. Authoritative rule-inventory sourcing, customer CI
report upload, SARIF vs. JUnit admission, and live runtime wiring remain open
owner responsibilities.
