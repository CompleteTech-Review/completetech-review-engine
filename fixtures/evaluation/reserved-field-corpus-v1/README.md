# Reserved protobuf field number corpus v1

This folder holds a versioned offline evaluation corpus for ReleaseGuard's
`diffProtobufNumberReservations` helper:

- `corpus.json`: fictional, caller-normalized `before` and `after` protobuf
  number inventories.
- `labels.json`: independently authored expected labels kept separate from the
  input fixtures and computed results.

## Case coverage

Scoreable cases (`status: "compared"`):

- `neighboring-range-and-scoped-message`: reuses `11` inside reserved range
  `10..12` and `13` from an adjacent singleton reservation, leaves neighboring
  tags `9` and `14` clean, and lets `fictional.catalog.v1.Item` use `10` and
  `11` legally.
- `range-endpoints-and-wide-interval`: reuses both inclusive endpoints of
  `100..100000` without interval expansion and leaves neighboring `99` and
  `100001` clean.
- `corrected-revision-reassigned-tag`: follow-up revision moving the reused tags
  to fresh numbers `15` and `16`.
- `added-field-outside-reserved-ranges`: independent clean change adding field
  `7` outside `4..6` and a new message using `5` legally.
- `clean-sibling-message-reuse`: independent clean change where a sibling
  qualified message uses tag numbers reserved on another message, plus a legal
  neighboring addition.

Unscored cases (`status: "inconclusive"`):

- `partial-inventory-incomplete-before`: `before.status` is `incomplete`; emits
  `inventory-incomplete` and keeps the supported reuse visible.
- `partial-message-incomplete-after`: retained message has `incomplete: true` on
  the head side; emits `incomplete-message`.
- `unknown-inventory-after`: `after.status` is `unknown` with no observed reuse;
  emits `inventory-unknown`.

Uncertain coverage is never reported as a clean `compared` result and is counted
separately under `unscoredCases`.

## Scoring and validation

The test in `packages/evidence/test/reserved-field-corpus.test.ts`:

- Rejects missing, orphan, empty, or repeated case IDs in either `corpus.json`
  or `labels.json`.
- Runs `diffProtobufNumberReservations` on every case in `corpus.json`.
- Matches reuse labels by exact `(fullName, fieldNumber)` pairs, one to one
  (each expected label can be matched at most once; duplicate observations count
  as false positives).
- Asserts source coordinates and inconclusive notices separately from the reuse
  precision/recall score.
- Reports `truePositives`, `falsePositives`, `falseNegatives`, `precision`,
  `recall`, and `unscoredCases`.
- Proves the scorer detects wrong labels (wrong message name, wrong field
  number, and duplicate observation).

## Replay

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/reserved-field-corpus.test.ts --maxWorkers=1
```

## Limitations

- These fixtures are synthetic, caller-normalized inventories only. They do not
  parse `.proto` files, invoke `protoc` or `buf`, authenticate extraction, or
  bind inventories to real revisions.
- The helper does not infer implicit reservations or check enum evolution, field
  cardinality, or release version selection.
- Every finding and notice carries the `evidenceLevel: 'static_tool'` ceiling.
- These local results describe this constructed fixture and offline helper only.
  They cannot establish an approved quality floor or change the external
  evaluation gate for ReleaseGuard.
