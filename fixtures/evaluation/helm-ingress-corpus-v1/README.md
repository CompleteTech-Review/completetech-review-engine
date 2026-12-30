# Helm Ingress backend corpus v1

These normalized JSON fixtures exercise `inspectHelmIngressBackends` against a
rendered multi-namespace inventory. They do not contain Helm templates or claim
that Helm was run. Replay them with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/helm-ingress-corpus.test.ts
```

Each case keeps its `labels` beside, but separate from, the normalized input.
The test computes observations from the input and scores exact matches to those
labels once each. The seeded case includes a missing Service and a numeric port
that matches only `targetPort`; the latter is labeled `missing-port` because
Ingress numeric references match the Service's declared `port`. Named and
numeric declared ports, resource backends, same-named Services in distinct
namespaces, duplicate Service identities, a partial namespace inventory, a
corrected seeded revision, and independent clean changes are covered.

The partial-inventory case is marked unscored because absence in an incomplete
namespace cannot establish a missing Service. Duplicate identities are scored
as ambiguous Services. These local synthetic results describe this helper's
offline behavior only. They cannot establish an approved evaluation floor or
change the external evaluation gate; an owner decision and the external replay
and evaluation work remain open.
