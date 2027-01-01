# SupplyShield manifest fanout corpus v1

`fixtures/evaluation/manifest-fanout-corpus-v1/corpus.json` holds synthetic,
caller-decoded pull request dependency observations for replaying
`buildDependencyManifestFanout`. Expected groups and manifest paths are authored
independently of helper output.

## Cases

| Case                             | Complete | Expected status | Groups | What it checks                                                            |
| -------------------------------- | -------- | --------------- | ------ | ------------------------------------------------------------------------- |
| `three-path-fanout`              | yes      | `complete`      | 1      | One package added across three distinct manifest paths                    |
| `repeated-row-one-path`          | yes      | `complete`      | 1      | Repeated identical row for one path collapses to one attributed manifest  |
| `same-name-different-ecosystems` | yes      | `complete`      | 3      | Same package name and version in `Cargo`, `PyPI`, and `npm` stay separate |
| `coexisting-versions`            | yes      | `complete`      | 2      | Coexisting versions in different manifests stay in separate groups        |
| `different-sources`              | yes      | `complete`      | 2      | `lockfile` and `manifest` observations remain separate groups             |
| `opposing-actions`               | yes      | `complete`      | 2      | `removed` and `added` entries stay separate without upgrade inference     |
| `complete-empty-control`         | yes      | `complete`      | 0      | Complete empty delta produces zero groups with `status: 'complete'`       |
| `partial-observation`            | no       | `inconclusive`  | 1      | Incomplete observation keeps its group visible without scoring as clean   |
| `partial-empty-observation`      | no       | `inconclusive`  | 0      | Incomplete empty delta stays inconclusive, not a clean empty control      |

## Scoring and metrics

Exact group scoring matches one-to-one on `(caseId, ecosystem, packageName, version,
action, source, manifests)` where `manifests` is compared by exact sorted membership.
Unmatched expected groups are misses; unmatched actual groups are extras.

On these local synthetic cases:

- **Scoreable cases (complete):** 7 of 9 (`coverage = 7/9`, approximately `0.7778`)
- **Inconclusive cases (excluded from clean scoring):** 2 of 9 (1 visible partial group retained in `partial-observation`, 0 in `partial-empty-observation`)
- **True positives:** 11
- **Extras:** 0
- **Misses:** 0
- **Precision:** 1.0 (`11/11`)
- **Recall:** 1.0 (`11/11`)

As a negative control on the scorer itself, the test exchanges the manifest paths
between the two equal-count groups in `coexisting-versions`. Exact scoring registers
both misses and extras (9 true positives, 2 misses, 2 extras; precision `9/11`, recall
`9/11`).

## Run

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/manifest-fanout-corpus.test.ts --maxWorkers=1
```

## Limits

This corpus measures only local offline grouping by `buildDependencyManifestFanout`
over synthetic decoded inputs. It excludes advisory lookup, vulnerability status,
upgrade or move inference, external corpora, live provider decoding, specialist model
evaluation, and evaluation floor or CI gate selection. Any per-agent floor and broader
corpus remain open for their owners.
