# Dependency transition cohorts evaluation note (v1)

`buildDependencyTransitionCohorts` in
`packages/evidence/src/dependency-transition-cohorts.ts` is an internal offline
SupplyShield helper that consumes caller-decoded dependency review changes via
`normalizeDependencyReviewDelta`. Within each ecosystem and package, it pairs a
removal and an addition inside the same manifest, then partitions each common
origin (`ecosystem`, `packageName`, removed `version`, removed `source`) by
exact destination (`version`, `source`) and reports sorted manifest witnesses
for every divergent split.

## Corpus coverage and independent labels

`fixtures/evaluation/dependency-transition-cohorts-v1/corpus.json` contains 8
synthetic cases with hand-authored clean, defect, and unknown labels:

- **Defect cases (3 complete cases, 3 exact split witnesses):**
  - `divergent-scoped-upgrade-with-duplicates`: scoped npm package
    `@acme/http-client` splitting from `1.4.0` (`lockfile`) to `2.0.0` and
    `2.1.0` across three manifests, alongside an exact duplicate observation
    and an unpaired addition.
  - `simultaneous-source-and-version-divergence`: PyPI `cryptokit` splitting
    from `3.1.0` (`pypi-mirror`) across both version and source destinations
    (`3.2.0`/`internal-wheelhouse`, `3.2.0`/`pypi-mirror`, and
    `3.3.0`/`internal-wheelhouse`).
  - `separated-unrelated-origins-with-one-split`: Cargo `serde` splitting from
    `1.0.190` (`crates-io`) while unrelated origins (`1.0.180`/`crates-io` and
    `1.0.190`/`vendor-mirror`) converging on `1.0.210` (`crates-io`) remain
    separate and excluded from the split witness.
- **Clean cases (3 complete cases, 0 expected splits):**
  - `uniform-upgrade-clean`: uniform scoped npm upgrade and uniform
    simultaneous PyPI version+source migration.
  - `convergent-unrelated-origins-clean`: three distinct origins converging on
    one destination without forming a split.
  - `unpaired-changes-and-distinct-ecosystems-clean`: cross-manifest unpaired
    additions/removals and identically named packages in separate ecosystems.
- **Unknown cases (2 incomplete cases, excluded from precision/recall):**
  - `incomplete-page-partial-upgrade`: `complete: false` with an unpaired
    removal whose matching addition may reside on an unfetched page.
  - `incomplete-page-observed-split`: `complete: false` retaining an observed
    partial split witness while marking the overall result `inconclusive`.

Conflicting input (mismatched versions or sources for the same ecosystem,
package, manifest, and action; foreign repository/revision bindings; unsafe
manifest paths; and record/field bound violations) is rejected by unit tests in
the same suite rather than silently scored.

## Local scoring

`packages/evidence/test/dependency-transition-cohorts.test.ts` matches complete
split witnesses one to one by `(caseId, ecosystem, packageName, origin.version,
origin.source, destinations)` with exact sorted manifest arrays, while keeping
incomplete (`inconclusive`) cases separate from both denominators:

- **True positives:** 3
- **False positives:** 0
- **Misses (false negatives):** 0
- **Local precision:** `1.00` (3 / 3)
- **Local recall:** `1.00` (3 / 3)
- **Unknown cases:** 2 (counted separately; `status: 'inconclusive'`,
  `evidenceLevel: 'static_tool'`)

Mutating a single expected manifest witness produces 1 false positive and 1
miss (`precision = 2/3`, `recall = 2/3`); adding a spurious split label to a
clean case produces 1 miss (`precision = 1.00`, `recall = 3/4`). Reversing the
change order leaves the replay score unchanged.

## Replay command

Run the focused unit and corpus replay suite from the repository root with one
worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/dependency-transition-cohorts.test.ts --maxWorkers=1
```

## Bounds and limits

- **Comparison bounds:** inherits `normalizeDependencyReviewDelta` limits
  (`10,000` input records counted before deduplication, implying at most
  `5,000` paired transitions, `5,000` cohorts, and `2,500` splits; maximum
  lengths of `256` for repository and version, `64` for ecosystem, `512` for
  package name and source, and `1,024` for manifest path).
- **Static evidence only:** retains `evidenceLevel: 'static_tool'`. Compares
  exact strings in UTF-16 code unit order; does not infer semantic version
  ordering, upgrade direction, installed dependency graphs, or vulnerability /
  supply-chain risk.
- **No I/O or runtime wiring:** performs no network, GitHub API, registry, or
  scanner execution, and is not exported from `@ctr/evidence`'s package entry
  point.
- **Not a release floor or external evaluation:** these metrics describe only
  this small synthetic local fixture. External `completetech-review-evals`
  cases (#427), per-agent quality floors, regression gates, and the Tier 0
  scanner pack (#375 / #426) remain open for their owners.
