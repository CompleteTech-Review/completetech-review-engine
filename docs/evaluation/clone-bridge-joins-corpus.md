# CleanCode clone bridge joins corpus v1

The [local corpus](../../fixtures/evaluation/clone-bridge-joins-v1/corpus.json)
contains six synthetic PRs with complete base and head pair inventories, changed
head lines and independently written labels. Vitest calls the internal
[`detectCloneFamilyJoins` helper](../architecture/clone-family-joining.md) directly.

Run the focused replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-bridge-joins-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

| PR                             | Expected joins | What the case checks                                                                                                           |
| ------------------------------ | -------------: | ------------------------------------------------------------------------------------------------------------------------------ |
| `changed-bridge`               |              1 | Blocks b and c move. Line 53 overlaps c in the head, while both families retain their base coordinates.                        |
| `bridge-outside-changed-lines` |              0 | With the same inventories, an edit at line 27 overlaps only the old location of c.                                             |
| `internal-shortcut`            |              0 | A new a–c edge stays inside the existing a–b–c family.                                                                         |
| `reversed-existing-pair`       |              0 | Reporting b–a alongside a–b adds no bridge.                                                                                    |
| `reversed-duplicate-bridge`    |              1 | Both orientations of c–e count once. A reversed base duplicate leaves three blocks and two distinct pairs in the first family. |
| `two-independent-joins`        |              2 | The b–g and d–f bridges connect four separate base families.                                                                   |

Each result must match the literal labels, including head IDs, paths, ranges and
changed-line flags. Each endpoint must retain its own base family root, block and
pair counts, representative and witness pair. Reversing all pair endpoints in both
snapshots must preserve the full result. These repeat runs do not add observations.

The scorer matches each join once by PR ID and the full join record. The focused
run produced **4 true positives, 0 false positives and 0 misses**. Precision and
recall were both 4 / (4 + 0) = **1.00**. In an isolated control, moving the
correct `changed-bridge` observation to `bridge-outside-changed-lines` produced
0 true positives, 1 false positive and 1 miss. Both metrics fell to zero.

These results cover only the supplied synthetic inventories and stable block IDs.
The replay does not run jscpd, validate clone extraction or measure live CleanCode
reviews. External evaluation, an owner-set quality floor and a manifest or prompt
regression gate remain outside this local replay.
