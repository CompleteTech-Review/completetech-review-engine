# APIShield request presence and null corpus v1

`fixtures/evaluation/request-presence-and-null-corpus-v1/corpus.json` contains
synthetic retained OpenAPI 3.0 JSON operations labeled independently for the
request required-property and request nullability comparators. The four primary
cases cover requiredness added, nullable support removed, both changes together,
and a clean unchanged operation. Additional cases cover both inverse changes,
the same property name on neighboring methods, response-only edits, and an
unsupported property reference that makes each analyzer inconclusive.

The replay scores complete results separately for each analyzer. Diagnostic
matching is one to one across code, path, method, property, media type and
evidence level, so a requiredness hit cannot mask a nullability miss. Inconclusive
status is checked per analyzer and excluded from complete-comparison scores. The
fixture currently yields two requiredness true positives and three nullability true positives, with zero
extras and zero misses: precision 1 and recall 1 for each analyzer. A focused assertion demonstrates that a
missing finding or a method-mismatched spurious finding fails the score.

Run locally from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/request-presence-and-null-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These scores describe only this synthetic corpus and the two existing narrow
comparators. They do not set production thresholds, establish external corpus
performance, validate OpenAPI schemas, or imply live API behavior. Production
thresholds and external corpus evaluation remain open for their owners.
