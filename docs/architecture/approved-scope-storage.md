# Approved scope storage and Markdown download

`downloadSealedScopeMarkdown` reads the exact requested version through `readPlannerScope`. The database reader joins the migrated planner session, immutable draft, structured scope and seal tables, so downloading an older approved draft does not follow the session's newer current draft. Markdown rendering preserves the projection's content and stable item ordering while escaping active Markdown and HTML input.

Retention and approval are separate facts. A retained, sealed version is available for reading, but the seal does not grant approval. The caller must independently verify an approval bound to the same tenant, repository, session, draft ID, version and content hash, and provide that binding to the renderer. A newer draft cannot replace the version named by that approval. Missing, unsealed or mismatched storage and approval bindings produce no download. Authorization and approval verification remain caller responsibilities; this path adds no HTTP route and does not change approval policy.

Run the owned PostgreSQL integration locally with:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/api exec vitest run test/approved-scope-storage.test.ts --maxWorkers=1
```

The test starts and disposes its own PostgreSQL instance, applies the repository migrations, stores successive synthetic scope drafts and seals, and exercises `downloadSealedScopeMarkdown` using the real `readPlannerScope` reader. Set `CTR_TEST_PG_BINDIR` when PostgreSQL binaries are not on `PATH`. The API integration test is skipped when neither `CTR_FIXTURE_TESTS` nor `DB_TESTS_REQUIRED` is set.
