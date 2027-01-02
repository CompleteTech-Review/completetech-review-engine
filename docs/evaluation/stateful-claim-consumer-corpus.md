# StatefulSet claim consumer corpus v1

`fixtures/evaluation/stateful-claim-consumer-corpus-v1/corpus.json` is a local,
versioned replay set for `inspectHelmStatefulClaimMounts`. It passes normalized
Kubernetes objects and projected render inventory metadata directly to the
inspector. It does not run Helm or assert that any storage was provisioned.

The cases hand-label complete findings by code, template document index, workload
identity, and claim name. The replay matches labels one to one, so duplicate output
cannot reuse a label. It covers three StatefulSets sharing the name `shared`: one
ordinary mount, one ordinary plus init-only device consumer, and one regular mount.
It also includes an unused claim, duplicate claim templates, a claim name colliding
with an explicit volume, two raw documents swapped against inventory identities,
and a malformed mount inventory beside an unaffected workload with a provable unused
claim.

The four replay cases produce five determinate findings: one unused claim in the
shared-name case, one ambiguous duplicate and one unaffected unused claim in the
collision case, one unused claim in the document-swap case, and one unused claim in
the malformed-inventory case. Local finding precision is 1.00 (5 matched of 5
reported) and recall is 1.00 (5 matched of 5 hand-labeled). The scorer's corruption
check changes one expected claim label and detects one miss and one extra, with
precision and recall both 0.00 for that intentionally corrupted one-finding replay.

Unavailable relationships are kept outside those rates. The two swapped document
slots yield `inventory-document-mismatch`; the malformed workload yields
`incomplete-pod-inventory`, so absence cannot be asserted for its claim. The
claim/explicit-volume collision is reported as a diagnostic and has no missing or
unused conclusion. Findings for the other workloads remain scored when one workload
is unavailable.

Run the focused replay from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/stateful-claim-consumer-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This local corpus measures only the static relationship inspector on synthetic
normalized inputs. It is not Helm rendering, runtime storage evidence, external
evaluation data, a production quality claim, or a quality floor. Production code,
external evaluations, and quality floors are unchanged.
