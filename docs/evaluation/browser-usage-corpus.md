# PlatformScout browser usage corpus

`browser-usage-corpus-v1` is a synthetic, offline evaluation corpus for
`findBrowserSupportRegressions` (`@ctr/evidence`). It uses pinned synthetic
support tables and fictional browser targets (`northstar` versions `"1"` and
`"1.0"`) with no browser execution, Browserslist resolution, or registry access.

## Cases

The fixture at `fixtures/evaluation/browser-usage-corpus-v1/corpus.json` covers
nine stable case IDs:

- `introduced-unsupported-feature` — adds an unsupported feature usage and checks
  that it is reported at the head location.
- `moved-preexisting-incompatibility` — moves an existing incompatible usage to a
  new line with the same occurrence ID so it stays `unchanged` and reports head
  coordinates.
- `reused-id-different-feature` — reuses an occurrence ID for a different feature
  and expects a new incompatibility.
- `repaired-new-use` — replaces the introduced unsupported feature with a
  supported one and expects no new incompatibility.
- `distinct-browser-version-strings` — keeps `"1"` and `"1.0"` distinct without
  numeric coercion (`"1"` remains `missing-entry`, `"1.0"` is `unsupported`).
- `conflicting-support-rows` — keeps conflicting support rows `unknown`
  (`conflicting-entries`) and disallows absence claims.
- `missing-table-revision` — keeps a revisionless table `unknown`
  (`missing-table-revision`, `tableRevision: null`) and disallows absence claims.
- `partial-before-inventory` — classifies unmatched unsupported usages as
  `indeterminateIncompatibilities` when `before.complete` is `false`.
- `partial-after-inventory` — sets `absenceClaimAllowed` to `false` when
  `after.complete` is `false`.

## Scoring

`packages/evidence/test/browser-usage-corpus.test.ts` requires the exact nine
case IDs and scores `newIncompatibilities` one to one by `(caseId, id, feature,
browser, version, repository, revision, path, line)` against the independently
authored labels in the corpus fixture.

Across the corpus there are 3 expected new incompatibilities: 3 true positives,
0 false positives, 0 false negatives, precision `1.00`, and recall `1.00`. A
separate test changes one expected target version from `"1.0"` to `"1"` and
asserts 0 true positives, 1 false positive (extra), and 1 false negative (miss),
giving precision `0.00` and recall `0.00`.

## Local command

```bash
pnpm --filter @ctr/evidence exec vitest run test/browser-usage-corpus.test.ts --maxWorkers=1
```

## Scope and limits

These results cover only this small synthetic offline corpus. Production code,
external datasets, and release thresholds are unchanged. This suite does not
measure live PlatformScout execution, real Browserslist/caniuse-lite resolution,
complete inventory extraction, trusted provenance, or CI quality gates.
