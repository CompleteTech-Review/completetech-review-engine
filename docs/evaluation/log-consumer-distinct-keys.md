# Offline structured-log consumer deduplication key distinctness

`compareLogConsumerDistinctKeys` is an internal offline helper in
`packages/evidence/src/log-consumer-distinct-keys.ts` that compares two
caller-normalized structured-log schema inventories (`before` and `after`) against
explicit consumer deduplication keys. It detects when changes to finite allowed
field domains cause two previously distinguishable event variants to admit a
common deduplication key tuple.

Runtime wiring, the SignalWatch manifest, and public `@ctr/evidence` exports
remain unchanged.

## Comparison semantics

- Each consumer declares its `id`, `schemaVersion`, and one or more named
  deduplication keys (`id`, `event`, ordered `fields`).
- Each event in `before` and `after` declares named `variants`, each with
  typed field definitions (`required`, `nullable`, and a `finite` set of
  explicitly typed `string`, `integer`, or `boolean` values, or `unbounded`),
  plus optional `correlatedFieldGroups` declaring fields whose joint domain is
  not an independent Cartesian product.
- For a pair of variants present in both `before` and `after` whose key fields
  are all required, finite, and uncorrelated in both revisions, the helper
  intersects each key component independently by `(type, value)` without
  enumerating the Cartesian product. Component intersection runs in
  $O(\min(|D_A(f_i)|, |D_B(f_i)|))$ time per key component.
- Two variants admit a common key tuple if and only if every component of the
  compound key has a non-empty intersection. If any component — including the
  final component — remains disjoint, no overlap is reported.
- Types are kept distinct: integer `200`, string `'200'`, boolean `true`,
  string `'true'`, empty string `''`, and `null` never collide across types.
  When a field's `nullable` flag is `true`, `null` is part of its effective
  domain, so making a second variant nullable on a key component can produce a
  newly shared `null` overlap even when non-null values stay disjoint.
- `key-overlap` is emitted only when two variants were disjoint in `before` and
  admit a common key tuple in `after`. Disjoint variants, pre-existing overlaps,
  and newly added variants do not emit `key-overlap`.
- Each `key-overlap` reports the consumer ID, consumer schema version, key ID,
  event name, key fields, canonically ordered variant pair `[left, right]`, and
  a deterministic synthetic witness picking the canonically smallest common
  element per component (`null < boolean (false < true) < integer < string`).
- Missing events, missing or optional required key fields, unbounded domains on
  key fields, and correlated field groups touching any key field emit explicit
  diagnostics (`missing-event`, `missing-required-field`,
  `unsupported-non-finite-domain`, `unsupported-correlated-domain`), exclude
  affected variants from overlap claims, and mark the result `inconclusive`.
  Correlated groups or unbounded fields outside the deduplication key do not
  block analysis.

## Input and output bounds

- `maxEvents`: 1,000 per inventory; `maxVariantsPerEvent`: 256;
  `maxVariants`: 10,000; `maxFields`: 10,000; `maxDomainValuesPerField`: 1,000;
  `maxTotalDomainValues`: 50,000; `maxCorrelatedGroups`: 1,000.
- `maxConsumers`: 1,000; `maxKeys`: 10,000; `maxKeyComponents`: 64;
  `maxTotalKeyComponents`: 20,000; `maxStringValueLength`: 128 (control-free).
- `maxDiagnostics`: 2,000 hard ceiling (optionally lowered per call via
  `maxDiagnostics`). Because consumers, keys, variants, and witness elements
  are processed in canonical order, output is invariant to reordered inventories
  and deterministic even when truncated (`truncated: true`,
  `status: 'inconclusive'`).
- Malformed inputs — including unexpected extra properties (such as raw log
  fields), invalid identifiers, non-safe integers or floats, control characters,
  empty non-nullable finite domains, duplicate identities or values, and
  oversized inputs — throw `invalid input` without echoing raw values. Inputs
  are never mutated.

## Verification

Run the focused Vitest suite from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-consumer-distinct-keys.test.ts --maxWorkers=1 --reporter=verbose
```

## Evidence limits

- **Evidence ceiling:** every result carries `evidenceCeiling: 'static_tool'`
  and is restricted strictly to static contract overlap between normalized
  declarations.
- **No log ingestion or runtime claims:** this helper does not ingest real logs,
  execute `promtool` or external validators, connect to live consumers, or claim
  observed event loss, duplicate suppression, or production traffic impact.
- **Schema assumptions:** soundness depends on caller-supplied schema
  normalization, completeness flags, and accurate `correlatedFieldGroups`
  annotations. Uncorrelated finite domains cannot model cross-field predicates
  or unbounded values; those cases remain explicitly `inconclusive`.
- **Unwired offline artifact:** integration with the SignalWatch manifest,
  sandbox runner, and Tier 0 baseline pipeline remains outside this change.
