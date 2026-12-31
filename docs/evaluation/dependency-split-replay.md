# Dependency split replay corpus v1

[`dependency-split-replay-v1`](../../fixtures/evaluation/dependency-split-replay-v1/corpus.json)
is a versioned synthetic replay exercising SupplyShield from
`normalizeDependencyReviewDelta` through `analyzeDependencyVersionCoexistence`
in `@ctr/evidence`. All coordinates, bindings, and labels are authored offline;
it performs no registry queries, no compatibility judgments, no live GitHub calls,
and sets no release thresholds.

## Corpus coverage

The corpus covers five synthetic cases:

- **`mixed-ecosystem-pr`**: a single PR where three ecosystems change at once:
  - `npm` (`@acme/logger`) gains a version split (`new_split`) from `["1.2.0"]`
    to `["1.2.0", "2.0.0"]` when `apps/web/package-lock.json` upgrades while
    `apps/api/package-lock.json` remains on `1.2.0`.
  - `pip` (`requests`) resolves a version split (`resolved_split`) from
    `["2.31.0", "2.32.0"]` to `["2.32.0"]` when `services/billing/requirements.txt`
    converges to `services/auth/requirements.txt`.
  - `go` (`github.com/acme/cache`) retains a two-version split
    (`unchanged_split`) at `["v1.4.0", "v1.5.0"]` while moving its `v1.4.0`
    occurrence from `services/edge/go.mod` (`syft`) to `services/worker/go.mod`
    (`dependency-review`).
- **`coordinated-upgrade`**: clean control PR upgrading `npm` `chalk` from
  `5.2.0` to `5.3.0` across both manifests together.
- **`shared-exact-version`**: clean control PR adding a second manifest using
  the same exact version `1.4.2` of `npm` `nanoid`.
- **`incomplete-base-inventory`**: `base.complete = false` with
  `delta.complete = true`; returns `inconclusive` with `headCoordinateCount: null`
  and no split claims.
- **`incomplete-delta`**: `base.complete = true` with `delta.complete = false`;
  returns `inconclusive` with `headCoordinateCount: null` and no split claims.

## Measured local results

`packages/evidence/test/dependency-split-replay.test.ts` scores `new_split`
entries one to one by case ID, ecosystem, package name, and exact `baseVersions`
and `headVersions` sets:

- Baseline corpus: 1 true positive, 0 false positives, 0 false negatives
  (precision `1.00`, recall `1.00`).
- Resolved and retained groups (`resolvedSplits` and `unchangedSplits`) are
  verified separately for status, manifest paths, and source attribution.
- Mutation check: changing one expected `headVersions` value (`2.0.0` to
  `2.0.1`) without changing the expected count drops precision and recall from
  `1.00` to `0.00` (0 true positives, 1 false positive, 1 false negative).

## Command and limits

Run the replay from the repository root with Node 24 and dependencies installed:

```bash
pnpm --filter @ctr/evidence exec vitest run test/dependency-split-replay.test.ts --maxWorkers=1
```

These metrics describe only this fixed synthetic corpus. They do not verify
runtime or semantic dependency compatibility, query external registries, measure
live agent performance, or establish a quality floor or CI release threshold.
Corpus acceptance and any evaluation floor remain owner decisions.
