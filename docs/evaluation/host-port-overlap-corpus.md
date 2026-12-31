# InfraSentry Pod host port overlap corpus v1

Run the local evaluation of [`findHelmPodPortHostCollisions`](../architecture/helm-pod-port-host-collisions.md)
from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/host-port-overlap-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Inputs

The [versioned fixture](../../fixtures/evaluation/host-port-overlap-corpus-v1/corpus.json)
records the expected pairs by hand before replay. Each case supplies regular
container declarations for a complete synthetic render of one template.

- `seeded-three-containers` labels all three pairs on TCP port 8080. The omitted
  and explicit wildcards match exactly. Each overlaps the specific IPv4 address.
- `seeded-identical-pods` labels one UDP pair at indexes 0 and 2 in each of two
  same-named Pods in different namespaces. The middle entry omits the host port.
- `clean-separate-pods` repeats one declaration in separate documents in the
  same namespace. Neither Pod has a second declaration.
- `clean-disjoint-bindings` separates active bindings by protocol, host port or
  specific IPv4 address. Zero and omitted host ports are inactive.

A separate generated matrix varies two containers independently. Each has 34
choices, combining ports 8080 and 8081, omitted protocol or TCP, UDP or SCTP,
and omitted host IP, `0.0.0.0`, `192.0.2.1` or `192.0.2.2`, plus two inactive
choices. A third container always binds `192.0.2.1` on port 8080 with the TCP
default. For each of the 1,156 Pods the test enumerates each unordered pair
once before replay. It requires equal active host ports and effective protocols
and tests whether the two bindings share either specific address. Both forms of
wildcard cover both addresses.

## Local results

Each observation can consume one matching label in its own case. The full pair
must match in either order, including template path, document index, workload
identity and namespace, protocol, host port, overlap kind, static evidence and
both containers' names, port indexes, normalized addresses and address sources.
An extra is a false positive and an unused label is a false negative. Precision
is matches divided by observations. Recall is matches divided by expected pairs.

| Replay                                                       | Matches | Extras | Misses | Precision | Recall |
| ------------------------------------------------------------ | ------: | -----: | -----: | --------: | -----: |
| Four hand-labeled cases                                      |       5 |      0 |      0 |      1.00 |   1.00 |
| Generated matrix                                             |     576 |      0 |      0 |      1.00 |   1.00 |
| Hand-labeled cases with the two UDP document indexes swapped |       3 |      2 |      2 |      0.60 |   0.60 |

Two further controls change only the observed pairs. Moving one UDP endpoint to
port index 1 leaves one match out of two in that case. Replacing one of the
three TCP pairs with a reversed duplicate leaves two matches out of three.

The suite requires complete results without diagnostics. It covers normalized
IPv4 inputs only and makes no claims about unsupported addresses, init
containers, Helm execution, cluster admission or scheduling. These local scores
do not measure agent quality. Runtime code, external evaluations, quality
thresholds and CI policy are unchanged.
