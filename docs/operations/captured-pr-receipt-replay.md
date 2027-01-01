# Captured PR receipt replay verification

[`snapshot-admission-owned.mjs`](../../apps/worker/test/support/snapshot-admission-owned.mjs),
invoked by
[`snapshot-admission.integration.test.ts`](../../apps/worker/test/snapshot-admission.integration.test.ts)
when `CTR_FIXTURE_TESTS=1`, extends the loopback GitHub capture and disposable
PostgreSQL 16 integration to verify the persisted consolidated review and
aggregate check payloads across redelivery. This advances local evidence for
#256 (`CTR-E01-F08-T01`) and #341 (`CTR-E07-F01-T04`) without claiming live
sandbox or M0 gate acceptance.

## Local proof

The integration runs real HTTP requests against a synthetic loopback GitHub
server, checked non-owner PostgreSQL transactions, snapshot admission, changed
area classification and the persisted mock worker. It verifies:

- **Persisted publication against fixture identity:** `review_execution_evidence.outcome.publication`
  matches independently known fixture values for `dryRun` (`true`), `writes`
  (`[]`), `repository`, `pullRequestNumber`, `headSha`, `reviewEventPolicy`
  (`comment_only`), `summary.reviewKey` (`run:<reviewId>`), `summary.runId`,
  `summary.headSha`, `summary.reviewEvent` (`COMMENT`),
  `summary.reviewEventPolicy`, `summary.checkConclusion` (`success`),
  `review.event` (`COMMENT`), `review.commit_id`, `check.name`
  (`CompleteTech Review`), `check.head_sha`, `check.status` (`completed`), and
  `check.conclusion` (`success`). The deterministic `reviewId` is computed
  independently as the first 32 hex characters of
  `sha256(tenantId:repository.toLowerCase():pullRequestNumber:headSha)`.
- **Redelivery replay:** after admitting and executing PR `#7` a second time,
  `review_execution_evidence` is read again. It retains exactly one receipt
  for the run, matches all publication fields above, and has an identical
  `outcome` document and `evidence_digest`.
- **Distinct PRs sharing a head SHA:** a second PR (`#8`) in the same
  repository with the exact same `headSha` is admitted, executed and replayed.
  Both PRs get distinct `runId`, `snapshotId`, `reviewId`, and receipt rows
  (two rows total for the tenant, exactly one per admitted run). Each receipt
  is re-read and checked against its own PR identity and derived `reviewKey`, so
  a join on SHA or repository + SHA alone cannot pass.
- **No remote writes:** inspecting the loopback server request trail confirms
  only `GET` requests and installation-token minting
  (`POST /app/installations/<id>/access_tokens`) were sent; no review, comment,
  or check write requests occurred.

## Running locally

With PostgreSQL 16 server binaries available and `CTR_TEST_PG_BINDIR` pointing
at their `bin` directory (plus `LD_LIBRARY_PATH` if the shared libraries are
not in the default linker path), run:

```sh
CTR_FIXTURE_TESTS=1 CTR_TEST_PG_BINDIR=<pg-bin-dir> \
  pnpm --filter @ctr/worker exec vitest run test/snapshot-admission.integration.test.ts --maxWorkers=1
```

Without `CTR_FIXTURE_TESTS=1` (or `DB_TESTS_REQUIRED=1`), the integration test
is skipped.

## Separate from live sandbox acceptance

This local proof uses synthetic loopback HTTP, disposable PostgreSQL, mock
execution and dry-run publication. It does **not** establish:

- a live GitHub App registration, installation lifecycle or webhook delivery on
  a sandbox repository (#341);
- an on-demand CI run against the real sandbox repository (#341);
- production Temporal, SQS, S3, KMS or paid model-provider execution;
- closure of the human-owned M0 gate blockers or posting of the head-bound M0
  gate receipt on the Program issue (#256).

Those items remain open and require repository/app maintainers and owner
decisions outside this offline workspace.
