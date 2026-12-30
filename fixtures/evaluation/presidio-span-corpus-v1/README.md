# Presidio span summary evaluation corpus v1

Offline, versioned synthetic corpus (`presidio-span-corpus-v1`) for replaying
already normalized span observations through `summarizePresidioOutput` in
`@ctr/evidence`.

No Presidio detector or live scanner is executed. All entity identifiers,
output IDs, revisions, offsets and ignored text fields are inert synthetic
values.

## Labels and evaluation kinds

Each case in `corpus.json` declares an `evaluationKind`:

- `determinate` — Completed analysis with hand-authored `expected` output,
  scored on per-entity multiplicities (`entityCounts`) for precision and recall.
  Includes duplicate, nested and overlapping spans across multiple entities, a
  clean completed empty analysis, and boundary spans in each supported
  coordinate system (`utf16_code_unit`, `unicode_code_point`, `utf8_byte`).
- `unknown` — Absent (`analysisState: "missing"`) or partial
  (`analysisState: "incomplete"`) analysis. Exact output and evidence
  attribution are asserted, and these cases are reported separately rather than
  folded into determinate precision/recall.
- `rejected` — Invalid inputs that must throw the fixed error message
  `invalid normalized input` without echoing rejected values: stale analysis
  revision, mismatched output ID, negative start offset, zero-width span,
  reversed span, and span end beyond `characterLength`.

Inert entity labels (`SYN_*`) carry no real-world personal data meaning and are
expected to match exact code-unit-sorted `entityCounts` with
`evidenceLevel: "model_inferred"` and `evidence: { "source": "model", "tier": 0 }`.
Exact duplicate `(entity, start, end)` spans count once; nested and overlapping
spans with distinct offsets each count. Unknown text/explanation/matchedText
properties in synthetic inputs must never appear in serialized output.

## Run locally

```bash
pnpm --filter @ctr/evidence exec vitest run test/presidio-span-corpus.test.ts --maxWorkers 1
```
