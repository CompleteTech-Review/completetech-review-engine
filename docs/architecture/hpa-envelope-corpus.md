# ScaleArchitect HPA envelope evaluation corpus

`packages/evidence/test/hpa-envelope-corpus.test.ts` contains a small local
evaluation corpus for the existing `compareHpaReplicaEnvelope` helper. Every
fixture is inline TypeScript data, so the suite needs no checked-in manifests,
cluster, model credentials or external evaluation store.

## Fixture assumptions

The cases model already-decoded `autoscaling/v2` HPA objects in base and head
snapshots. Their namespace and name form the object identity; the manifest path
may move without changing that identity. The corpus covers a lowered maximum and
raised minimum on one retained object, an unchanged moved manifest, a target
change, bounds corrected in the head, same-name objects in separate namespaces,
and a duplicate head identity.

Labels identify the namespaced object, replica field and direction for bound
regressions. `target-changed` and `inconclusive:<reason>` have separate labels,
so a target change or identity uncertainty cannot be counted as a replica
regression. Predictions are matched one-to-one: one prediction can consume only
one expected label, and swapped namespaces or duplicate predictions affect
precision and recall. The suite asserts `model_inferred` attribution on both
the comparator result and every observation.

## Evaluation limits

These are deterministic comparator fixtures, not outputs from a ScaleArchitect
model run. The perfect scores assert agreement between the current comparator
and hand-authored expected labels; they do not establish model precision or
recall, a per-agent floor, or a regression gate. The corpus does not exercise
GitHub replay, YAML decoding, manifest registration, prompt or manifest changes,
or external storage. Wiring corpus execution into the authorized evaluation
harness, adding seeded model cases, choosing owner-approved quality targets, and
gating changes remain integration work.
