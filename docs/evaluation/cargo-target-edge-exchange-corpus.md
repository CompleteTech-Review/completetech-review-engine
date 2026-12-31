# Cargo target edge exchange corpus v1

This local ArchGuard evaluation checks
[`detectCargoTargetEdgeDrift`](../architecture/cargo-target-edge-drift.md)
against [five synthetic cases](../../fixtures/evaluation/cargo-target-edge-exchange-corpus-v1/corpus.json).
Run the focused suite from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/cargo-target-edge-exchange-corpus.test.ts --maxWorkers=1
```

## Labels and replay

The fixture records the resolved dependencies of `app` by target for base and
head. Each case also has a separate matrix labeled by hand before replay.
Rows identify the canonical source, destination and dependency kind. Columns
follow the fixture's target order (macOS, Windows, Linux). Each cell says
whether the edge was retained, lost, gained or absent on that target.

The suite checks both input inventories against every cell. It builds Cargo
metadata from the dependency lists alone and uses the matrix to check the
classification, package IDs and exact base, head, retained, lost and gained
target lists. Every case must produce a complete comparison without diagnostics,
including the two clean controls.

| Case                         | Expected result                                                                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package-exchange`           | Both packages retain macOS. `codec` loses Linux and gains Windows. `wire` loses Windows and gains Linux. Both edges count as `shrunk`.                      |
| `loss-removal-and-rename`    | `codec` loses Linux and retains macOS. `wire` disappears on all three targets and counts as `removed`. Renaming the `helper` import preserves its coverage. |
| `same-package-kind-exchange` | The same `helper` import loses Windows for `build` and Linux for `dev`. Each kind gains the other's lost target and retains macOS.                          |
| `alias-only`                 | The old and new import names resolve to the same canonical `codec` package. Coverage stays unchanged.                                                       |
| `gain-only`                  | Adding Linux coverage for `wire` produces no loss.                                                                                                          |

Both exchanges preserve four edges per revision when counted by kind, with
two on macOS, one on Windows and one on Linux. Counts alone miss the exchange.

## Local scores

Each observation can consume one exact label, including case ID, classification,
canonical endpoints, kind, revision package IDs and all five target lists.
An unmatched observation is a false positive, including any report on a clean
case. An unmatched label is a miss. Precision divides matches by observations
and recall divides matches by labels.

| Replay                                           | Matches | False positives | Misses | Precision | Recall |
| ------------------------------------------------ | ------: | --------------: | -----: | --------: | -----: |
| Five cases, five shrunk edges and one removal    |       6 |               0 |      0 |       6/6 |    6/6 |
| Swap the target lists between `codec` and `wire` |       4 |               2 |      2 |       4/6 |    4/6 |
| Swap the target lists between `build` and `dev`  |       4 |               2 |      2 |       4/6 |    4/6 |
| Repeat one observation                           |       6 |               1 |      0 |       6/7 |    6/6 |

Each control changes a copy of the observations and leaves the labels intact.
The fixture simulates trusted tool observations to exercise the `static_tool`
comparison path. It cannot establish provenance or real build behavior. No
Cargo process, registry, model or external evaluation harness runs. These
scores apply only to this fixture. They set no per-agent quality floor and
make no change to manifest or prompt regression gates.
