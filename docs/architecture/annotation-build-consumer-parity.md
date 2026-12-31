# Annotation ingestion and frontend build consumer parity

`annotation-build-consumer-parity.test.ts` replays one complete synthetic view through
`ingestCheckAnnotations` with a fake reader and separately through
`projectFrontendBuildAnnotations` with caller-selected app/run IDs. The hand-labelled
expectations cover two apps, two uploads, a fully verified unrelated run, an upload
overlap whose relation is unknown, an annotation whose unrelated attestation appears
in only part of the upload inventory, and a run excluded from the projection selection.

Both paths count the diagnostics for `(11, 101)` and `(22, 201)`. The possible-overlap
run `(22, 202)` and partially attested run `(11, 102)` stay unresolved. The unselected
run `(22, 203)` does not enter the projection. The test checks exact diagnostic
locations and app/run identities, each run's countable and unresolved indexes, and
projection unresolved counts. It reverses run and upload order, then repeats projection
with a smaller selected subset. A partial unrelated-run inventory never promotes a
run to full eligibility.

Run the local replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/annotation-build-consumer-parity.test.ts --maxWorkers=1
```

This is offline unit evidence for the reconciliation and consumer projection APIs.
The fixture supplies a complete snapshot and selected IDs directly; it does not prove
discovery, source completeness or freshness, GitHub authorization, UI wiring, or review
decisions. Those remain responsibilities of the owning callers and require integration
evidence outside this replay.
