# ModelGuard dictionary key restrictions corpus v1

Each of the eight synthetic PRs in
[`dictionary-key-restrictions-v1`](../../fixtures/evaluation/dictionary-key-restrictions-v1/corpus.json)
pairs decoded output schemas with independently written diagnostic labels.
Vitest passes only the before and after schemas to the internal
[`compareModelOutputPropertyNames`](../architecture/model-output-property-names.md)
comparator (version `1.0.0`).

Three PRs remove key restrictions while preserving the dictionary value schema.
One drops the enum and both length limits from `["analysis", "scores"]` while
leaving the literal property `["analysis.scores"]` unchanged. Another drops the
minimum from `counts` and the maximum from `notes`. The third replaces the
`labels` enum with empty `propertyNames`. A fourth PR adds two distinct names
and widens both length limits on `flags`.

The four clean controls change only a dictionary value type, reorder and repeat
allowed names, narrow length limits, or rename an unrelated required output.
Each must return a complete comparison with zero diagnostics.

## Replay

Run from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/dictionary-key-restrictions-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The scorer matches each label once by PR ID and complete diagnostic, including
path segments, constraint kind, code, evidence level and any counts or bounds.
The run measured **9 true positives, 0 false positives and 0 misses**.
Precision and recall were both **1.00** (9/9). Moving the `labels` finding to
the value-only PR yields one false positive, one miss and zero matches for that
pair. Separate checks reject the dotted sibling path and count a duplicate
finding as an extra.

## Limits

These scores measure explicit `propertyNames` changes on supported synthetic
inputs. The comparator checks each restriction independently, so several
diagnostics can describe one dictionary. All evidence is `model_inferred`.
The replay does not measure schema extraction, overall compatibility, provider
enforcement or full ModelGuard review quality. The external evaluation corpus,
owner-set quality floors and regression policy remain unchanged.
