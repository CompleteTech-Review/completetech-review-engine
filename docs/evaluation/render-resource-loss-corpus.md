# Helm render resource loss corpus v1

`fixtures/evaluation/render-resource-loss-corpus-v1/corpus.json` is a synthetic
offline replay for the handoff from `projectHelmRenderInventory` to
`compareHelmResourceLoss`. Its four scorable pairs cover removal of one of two
namespaced siblings, movement between templates with reordered documents, a
chart version change under stable render context, and an explicit namespace
change. Labels match one to one on API version, kind, name, namespace, and the
lost resource's original template path and document index.

The replay records 3 true positives, 0 false positives, and 0 false negatives
(precision 1.00, recall 1.00) across those four pairs. A same-count mutation of
the namespace label produces 0 hits, 1 false positive, and 1 false negative.
Different render contexts and an incomplete render are verified separately and
excluded from the precision and recall denominators. A duplicate full identity
is also kept separate as an invalid fixture and must throw `invalid normalized
input`.

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/render-resource-loss-corpus.test.ts --maxWorkers=1
```

## Scope and limitations

These results measure only the listed fictional fixture and offline projection
and comparison helpers. They do not establish that Helm or kubeconform ran,
validate deployed state, or measure real charts, render coverage, production
quality, or external evaluation performance. The caller remains responsible for
the identity and completeness of supplied render inputs and for choosing a
context key that represents all inputs relevant to comparability.
