# Pact revision cohort corpus v1

`fixtures/evaluation/pact-revision-cohort-corpus-v1/corpus.json` is an offline,
synthetic corpus for `evaluatePactInteractionVerification`. Its five cases pin
independent expected result classifications, exact finding associations, and
resulting evidence levels for a consumer/provider cohort across contract
revisions. The inventory covers a mismatch moving between interactions, an old
revision mismatch followed by a clean revision, identical descriptions for two
consumers, and pending plus setup failure records.

Run the focused test from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/review exec vitest run test/pact-revision-cohort-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test checks each case's exact record associations and finding levels, then
replays cases and result inventories in reversed order. It scores whether a case
contains a verified mismatch and scores exact `(result ID, finding ID)`
attributions separately. The synthetic labels currently yield case precision 1
and recall 1 across four positive cases, and finding attribution precision 1
and recall 1 across four labelled verified mismatches. Swapping one expected
finding attribution yields precision 0 and recall 0 in the scorer control.

These scores measure only this authored corpus and the offline adapter. They do
not claim a Pact service or verifier ran, prove production ingestion or trusted
attestation, or establish an APIShield quality floor. Pact execution,
production ingestion, and floor decisions remain outside this corpus.
