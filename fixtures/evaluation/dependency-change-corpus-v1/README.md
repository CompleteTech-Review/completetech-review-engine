# SupplyShield dependency-change corpus v1

This fixture directory evaluates `normalizeDependencyReviewDelta` on synthetic,
versioned dependency-change records attributed to a pull request across two npm
workspaces (`apps/web`, `packages/core`) and a Python workspace
(`services/worker`).

## Layout

- `corpus.json` — input cases only (`trusted` provenance binding and
  `DependencyReviewInput`). Contains no expected labels.
- `expected.json` — independently authored expected labels, kept separate from
  inputs and computed results.

## Coverage

- `upgrade-pair-two-workspaces` — upgrade expressed as a removed/added pair,
  scoped npm addition, and pip removal across workspaces.
- `similar-names-separate-manifests` — similarly named packages in the same
  manifest and identical package/version across separate workspace manifests.
- `corrected-revision` — follow-up head retaining only the intended upgrade pair.
- `clean-empty-comparison` — complete empty dependency delta.
- `clean-independent-bump` — independent clean patch bump pair.
- `incomplete-response` — partial response (`complete: false`), kept out of
  complete change scores and reported under `unscoredCases`.
- `stale-head-binding` — stale envelope `headSha`, rejected and reported under
  `unscoredCases`.
- `stale-base-on-change` — stale per-change `baseSha`, rejected and reported
  under `unscoredCases`.

## Replay

Run the evidence corpus test with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/dependency-change-corpus.test.ts --maxWorkers=1
```

The test validates schema/version metadata, rejects missing or repeated case IDs
between `corpus.json` and `expected.json`, runs `normalizeDependencyReviewDelta`
on every fixture, checks exact `validatorVersion` and `binding` provenance,
scores exact matches one-to-one (case ID, ecosystem, manifest, package name,
action, version, source), reports precision, recall, and `unscoredCases`, and
verifies that a wrong label is detected as a false positive and miss.

## Limitations

- All inputs are synthetic offline fixtures. This corpus does not parse a GitHub
  wire payload, call GitHub, look up advisories, infer vulnerabilities, or
  verify that any scanner ran.
- `normalizeDependencyReviewDelta` trusts the caller's `complete` flag and
  authenticated repository/base/head binding; provenance verification against a
  live forge remains the caller's responsibility.
- Local results from this corpus cannot establish an approved per-agent
  evaluation floor or change the external evaluation gate for SupplyShield
  (#427). Live/mock replay (#409), specialist inputs (#425 and #426), and owner
  approval are still required externally.
