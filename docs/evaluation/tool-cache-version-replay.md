# PipelineGuard tool cache version replay

`tool-cache-version-replay.test.ts` runs the pinned actionlint, zizmor, and
hadolint pack through the PipelineGuard runner, cached executor, in-memory result
store, and SARIF normalizer. It first runs one complete request and then repeats
that request with the exact same admitted snapshot, configuration reference,
configuration digest, blob digest, and changed lines. The executor is called only
for the first run; the second still normalizes each returned byte report and
records the declared pin, snapshot, and matching normalized tool provenance.

The replay changes actionlint from `1.2.3` to `1.2.4` in both the pack declaration
and request while retaining the sibling pins and other inputs. That pin produces
a fresh executor call and `1.2.4` report provenance; the unchanged tools hit the
cache. A separate replay warms a clean `1.2.3` actionlint report, then makes the
`1.2.5` executor fail. The result is `execution_failed`, with no normalized
`1.2.5` evidence, so the earlier clean report cannot satisfy the changed pin.
Reverting to the original pins is compared with a cold execution for equal
normalized reports and receipts.

The test also supplies an inconsistent pack declaration and request pin, and a
pre-cancelled request. Incomplete and cancelled work produces no successful
evidence, executor side effects for cancellation, or ingestion for refused
reports.

## Focused replay

Run:

```bash
pnpm --filter @ctr/evidence exec vitest run test/tool-cache-version-replay.test.ts --maxWorkers=1
```

This offline replay establishes cache-key separation by pinned version, reuse of
the exact snapshot's report bytes, re-normalization with current provenance,
failure isolation across versions, and parity between a reverted warm report and
cold execution. It uses only synthetic SARIF bytes and an in-memory executor and
store. It does not install or execute scanner tools, establish production digest
authority, or test durable cache behavior or live GitHub evidence.
