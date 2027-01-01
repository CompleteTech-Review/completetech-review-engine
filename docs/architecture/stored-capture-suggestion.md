# Stored admitted capture suggestion preview

`stored-capture-suggestion.test.ts` runs `previewAdmittedSuggestions` against a
capture admitted by `openCommitSnapshotStore` and read by the database-owned
`openAdmittedCaptureReader`. Its reader role has SELECT access only. The synthetic
TypeScript file includes multibyte text, matching Git blob bytes, and a unified hunk
whose right side matches the admitted file. The dry run checks the exact right-side
line, suggestion text, reviewed commit, and empty writes.

The owned fixture also checks a run identifier that does not exist in the store, a
candidate whose expected text is wrong, and installation suspension after the first
successful read but before the second read. The latter must reject the preview. It
then confirms that `github_publications` and `review_execution_evidence` remain empty.

Run the suite with `CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker test
test/stored-capture-suggestion.test.ts`. Set `DB_TESTS_REQUIRED=1` to require the
owned database tests in the repository test task. The test starts and owns a
disposable PostgreSQL instance using the existing database fixture; its `finally`
block closes the reader and fixture, which removes the temporary server and data.
No Docker service, GitHub credentials, or external account is used.

This is offline integration evidence for stored admission and dry-run composition.
It does not test a live GitHub head recheck, publication, or execution. The adapter
and reader retain their existing APIs and publication boundaries.
