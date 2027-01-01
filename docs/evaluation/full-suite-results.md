# Offline full suite results

`fullSuiteResults` combines trusted terminal receipts with an independently supplied
expected matrix. The caller chooses `nightly` or `pre-release`, supplies the corpus
digest and recorded-reference configuration for every expected slot, and provides
receipts obtained from the trusted store. A slot is the pair of corpus digest and
configuration digest. The caller must isolate one trusted tenant and establish the
authenticity of both receipts and expected configurations.

The report first validates all receipts with `groupedReceiptReport`. Exact receipt
replays count once. A slot with no receipt is missing; multiple distinct run IDs
for a slot are duplicate; receipts outside the matrix are unexpected; and a
non-completed receipt for an expected slot is unfinished. Duplicate slots do not
contribute metrics. Only unique completed expected slots contribute grouped quality
metrics. Empty matrices are partial because they provide no evidence of a suite.
The report is complete only when every expected slot has exactly one completed
receipt and there are no unexpected receipts.

The returned summary is bounded to 1,000 expected slots and 10,000 receipt inputs.
It contains corpus/configuration digests, run IDs, status and the metrics already
exposed by `groupedReceiptReport`; it does not export source, configuration bodies,
or provider output. `runIdentity` is a deterministic digest of run kind and the
sorted expected slots, so retries for the same matrix and kind reuse the notification
identity. Nightly and pre-release runs have different identities.

An injected `OwnerNotifier` receives an independent deep copy of each partial report.
Changes made by the notifier, including changes made while delivery is pending or
after it settles, cannot alter the authoritative report returned to the dashboard
caller. Delivery is attempted once per call; callers can retry using the same
`runIdentity`. Its outcome is returned as `sent` or `failed`, separately from the
evaluation status, so a failed notification does not turn an evaluation result into
an evaluation failure. Complete reports skip notification. This is an offline
reporting boundary only: scheduling, external message delivery, provider execution,
and release gates remain caller responsibilities.

## Synthetic example

Given an expected matrix with two slots and a completed receipt for only the first,
the summary has this shape (digests and IDs are illustrative):

```json
{
  "version": 1,
  "runKind": "nightly",
  "runIdentity": "<stable digest>",
  "status": "partial",
  "expectedRuns": 2,
  "completedRuns": 1,
  "missing": [
    { "corpusDigest": "<corpus digest>", "configurationDigest": "<configuration digest>" }
  ],
  "duplicate": [],
  "unexpected": [],
  "unfinished": [],
  "groups": [
    {
      "corpusDigest": "<corpus digest>",
      "completedRuns": 1,
      "completedCases": 24,
      "metrics": { "precision": 0.92 }
    }
  ]
}
```

The notifier receives this report and the same `runIdentity` on a retry. These
digests and metrics are synthetic, not a production run or dashboard publication.
