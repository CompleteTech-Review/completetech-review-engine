# InfraSentry Helm Secret reference scope corpus v1

The [six fictional renders](../../fixtures/evaluation/helm-secret-reference-scope-corpus-v1/corpus.json)
pair decoded documents with hand-written labels. Each case ID identifies a render.
The replay gives [`inspectHelmIngressTlsReferences`](../architecture/helm-ingress-tls-references.md)
and [`checkHelmPullSecretLinks`](../architecture/helm-pull-secret-links.md) the
same inventory of `v1` Secret identities. Only authoritative namespaces count as
complete. ConfigMaps remain in the rendered documents and never enter the Secret
inventory. Secret and ConfigMap documents contain only identity metadata.

| Case                        | Expected outcome                                                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clean-both-namespaces`     | The Ingress and Pod named `kite` in each namespace use their local `glow` Secret. The additional `finch` Pod in `lilac` also resolves.                                  |
| `seeded-one-secret-removed` | Removing only the `lilac` Secret leaves its ConfigMap and the `saffron` Secret intact. The Ingress and both Pods in `lilac` now reference a missing Secret.             |
| `clean-multiple-pulls`      | All three pull references on `Deployment/loom` resolve. The Ingress also uses `spool`.                                                                                  |
| `seeded-multiple-pulls`     | The Deployment lacks `dusk` and `dawn`. Both consumers still have `spool`.                                                                                              |
| `omitted-namespaces`        | The Ingress uses `default`, where `pebble` resolves and `brook` is missing. Both Pod references stay uncertain with a null namespace.                                   |
| `incomplete-inventory`      | The render is complete but the `lilac` inventory is uncertain. TLS reports `unknown-external-dependency` and the Pod reference is uncertain. Neither counts as missing. |

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-secret-reference-scope-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

All 15 tests passed. The replay checks every TLS observation and every pull
finding or uncertain reference. Resolved pulls produce no output. Only confirmed
`missing-secret` labels enter the score. Each prediction can consume one label
in its own case, matching consumer kind and name, document index, reference kind,
namespace and Secret name.

| Reference kind | True positives | False positives | Misses | Precision | Recall |
| -------------- | -------------: | --------------: | -----: | --------: | -----: |
| Ingress TLS    |              2 |               0 |      0 |       2/2 |    2/2 |
| Image pull     |              4 |               0 |      0 |       4/4 |    4/4 |
| Total          |              6 |               0 |      0 |      1.00 |   1.00 |

Changing only the expected namespace, reference kind or consumer on the seeded
Ingress produces two matches, one extra and one miss in that case. Precision and
recall each fall to 2/3. Repeating one pull finding in `seeded-multiple-pulls`
reduces precision to 2/3 and leaves recall at 1.

These measurements describe two offline helpers on synthetic inputs. The replay
runs without Helm, cluster access or external services. It leaves the external
evaluation dataset, agent quality floor and regression gates unchanged.
