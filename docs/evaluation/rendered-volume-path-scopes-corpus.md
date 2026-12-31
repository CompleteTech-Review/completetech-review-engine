# InfraSentry rendered volume path scopes v1

The [local corpus](../../fixtures/evaluation/rendered-volume-path-scopes-corpus-v1/corpus.json)
stores one synthetic Pod inventory per render. `checkHelmDownwardVolumePaths`
reads the decoded documents directly. The test walks the same documents to give
`reviewHelmContainerVolumeMounts` the regular and init container mounts, preserving
the template path, document index and mount index. Both helpers receive the same
chart, revision and completeness.

## Cases

The three Pods in `seeded-scopes` are all named `loader`. Their namespaces
distinguish the workloads even when the container names and paths repeat.

| Namespace | File conflicts in the `facts` volume                                        | Mount conflicts in the `prepare` init container |
| --------- | --------------------------------------------------------------------------- | ----------------------------------------------- |
| `blue`    | `identity` blocks `identity/labels`. Sources 0 and 2 repeat `profile/name`. | `facts` and `work` both target `/run/import`.   |
| `green`   | A direct downwardAPI file named `profile` blocks `profile/name`.            | None. The mount paths are nested.               |
| `amber`   | None. Two files share the `profile` directory.                              | `facts` and `work` both target `/run/import`.   |

In `clean-shared-paths`, distinct files share the `identity` and `profile`
directories. The sibling containers `loader` and `reporter` mount different
volumes at `/run/import`. Neither helper reports a collision.

In `partial-render`, both helpers report `render-unavailable` and no findings.
The mount review is `inconclusive`. This one render counts as unavailable and
is excluded from clean cases and both scores. A separate check changes only
completeness to confirm that the input contains both kinds of collision.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/rendered-volume-path-scopes-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matched each observation to at most one independently written label
within its render and scope. Both scopes require the full workload identity and
finding code. A file match includes the template and document, volume name and
index, and both source and item positions. A mount match includes the container
kind and name, absolute path, and every volume with its source locations.

| Scope            | True positives | False positives | Misses | Precision | Recall |
| ---------------- | -------------: | --------------: | -----: | --------: | -----: |
| File pairs       |              3 |               0 |      0 |      1.00 |   1.00 |
| Mount collisions |              2 |               0 |      0 |      1.00 |   1.00 |

Precision divides matches by observations. Recall divides matches by expected
labels. Changing one projected item index produced one extra and one miss,
reducing both rates to 2/3. Swapping the two blue mount sources reduced both
mount rates to 1/2. Repeating a mount observation reduced precision to 2/3 and
left recall at 1.

These measurements cover only synthetic `static_tool` evidence. No Helm command,
cluster, model or external evaluation ran. The results set no agent quality
floor or regression gate.
