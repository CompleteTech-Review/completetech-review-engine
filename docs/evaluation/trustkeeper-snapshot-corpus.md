# TrustKeeper snapshot assessor synthetic corpus v1

The six fictional cases in
`fixtures/evaluation/trustkeeper-snapshot-corpus-v1/corpus.json` evaluate
`assessTrustKeeperCiSnapshot` with normalized observations and a fixed synthetic
scope. Expected per-finding levels and availability messages are authored from
the scenario descriptions independently of the assessor. Keep all case IDs
stable within v1; use a new version for incompatible label changes.

Cases cover a test reproduced for one of two findings while the other receives
only an unrelated result, a runtime confirmation, preservation of a stronger
prior level, a clean negative result, a Tier 0 observation, an empty incomplete
snapshot, and an empty complete snapshot. Both finding card and review summary
availability are checked where a card exists; the complete empty case checks
the summary and the empty finding-card collection separately.

Result labels are `(findingId, evidenceLevel)` pairs. They are matched one to
one, so an extra result cannot consume an expected label twice. Precision and
recall use explicit denominators (`TP + FP` and `TP + misses`) and return `null`
for a zero denominator. Changing a resulting-level label produces one miss and
one extra. The fixture also asserts stable case IDs and separately checks card
and summary text.

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/review exec vitest run test/trustkeeper-snapshot-corpus.test.ts --maxWorkers=1
```

This is a synthetic offline evaluation of the complete snapshot assessor only.
It does not access external identity systems, customer accounts, GitHub, or
services, and does not execute a harness or produce real security evidence. It
does not change production code, external datasets, or release thresholds.
