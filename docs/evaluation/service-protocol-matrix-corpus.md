# Helm Service protocol matrix evaluation corpus

`service-protocol-matrix-corpus-v1` is a decoded, synthetic, offline replay of
`inspectHelmServiceProtocolLinks`. One Service selects Deployment, StatefulSet,
DaemonSet and ReplicaSet workloads in the same namespace. Its named `web` target
resolves to different numbers per workload, while a numeric UDP target exercises
independent protocol matching. The matrix includes implicit TCP, explicit TCP
and UDP, two compatible declarations for one target, protocol mismatches, a
missing declaration, and a same-label workload in another namespace.

The test labels each observation with the Service port, Service source, workload
identity and source where present, status, resolved target number, protocols and
evidence level. Expected identities are hand-authored in the fixture, separately
from replay output. Labels are matched one to one, so duplicate observations
cannot satisfy a single expected finding. A deliberate corruption removes one
label and inserts a spurious one; the test expects one miss and one extra.

Local determinate results are 8 true positives, 0 extras and 0 misses:
precision 1.00 and recall 1.00. The selector with no matching workload and the
incomplete render each produce an unresolved observation. They are counted and
reported separately, with one unavailable case of each kind; neither enters the
precision or recall denominator.

Replay command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/service-protocol-matrix-corpus.test.ts --maxWorkers=1
```

This corpus measures only the local normalized-input helper. It does not measure
Helm rendering, external endpoint state, cluster routing, external evaluations,
or a quality floor. Production code, external evaluations and quality floors
are unchanged.
