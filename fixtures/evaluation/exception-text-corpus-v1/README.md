# License exception text coverage corpus v1

Synthetic, versioned fixtures replayed offline through
`assessLicenseExceptionCoverage` in
`packages/evidence/test/exception-text-corpus.test.ts`.

Expected outputs in `corpus.json` are authored independently of the
implementation. This corpus evaluates mechanical text-coverage reporting only;
it does not decide legal compliance, retrieve exception text, or change release
thresholds.

## Coverage labels

Each package-version-exception tuple is emitted and scored once per case (even
when an exception identifier repeats inside `WITH` nodes under `AND` or `OR`
for the same package version):

- `present`: a recognized exception identifier has a matching entry in
  `reviewedExceptionTexts`.
- `missing`: a recognized exception identifier has no matching entry when
  `inventoryCompleteness` is `complete`.
- `inventory-incomplete`: a recognized exception identifier has no matching
  entry when `inventoryCompleteness` is `incomplete`.
- `unknown`: the normalizer recorded an `unknown-exception` diagnostic for the
  identifier. Unknown entries remain `unknown` even when a matching text entry
  is supplied under a `complete` inventory.

Precision and recall are computed strictly over **determinate** tuples
(`present`, `missing`, and `inventory-incomplete`). `unknown` tuples are
counted and reported separately so unrecognized identifiers do not skew the
determinate precision/recall score.

## Fixture cases

1. `compound-and-or-repeated-and-versions`: two versions of `acme-core` with
   `WITH` under `AND` and `OR`, repeated `Classpath-exception-2.0`, an
   unrelated text entry, and one recognized missing exception under a complete
   inventory.
2. `incomplete-inventory-distinct-from-missing`: two versions of `acme-core`
   under an incomplete inventory so absent recognized text reports
   `inventory-incomplete` rather than `missing`.
3. `unknown-exception-with-complete-inventory`: an unknown exception remains
   `unknown` even with supplied text and a complete inventory, while a sibling
   recognized exception is `present` and `executed` provenance retains
   `static_tool`.
4. `mixed-scan-statuses-no-exceptions`: `conflict`, `unsupported`, and
   `missing` scan rows preserve their `scanStatus` with empty `exceptions`
   lists and ignore unrelated supplied text.
5. `clean-all-covered-static-tool`: repeated exception under `AND` and `OR`
   with all recognized exceptions covered and `static_tool` attribution
   preserved.

## Local Vitest command

Run the single corpus test with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/exception-text-corpus.test.ts
```
