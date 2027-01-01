# TestPilot hunk support breaks

`buildTestpilotHunkSupportBreaks` is an internal, offline view over `buildTestpilotLineMap` that follows the same hunk inventory conventions as `buildTestpilotHunkAttribution`. Its caller supplies a repository and head binding, changed files with identified non-overlapping diff hunks, and independently attributed per-test coverage reports.

For each file and hunk, the helper scans the mapper's covered line intervals in ascending order and clips them to the hunk boundaries without expanding ranges into individual lines. Whenever two adjacent clipped covered ranges inside the same hunk (`previous.end + 1 === current.start`) have disjoint sorted test ID sets, it records the file path, hunk ID, boundary lines (`leftEndLine`, `rightStartLine`), and both ordered test ID lists (`leftTestIds`, `rightTestIds`).

Uncovered or uninstrumented lines break adjacency and are never bridged. State is reset for each hunk and each file, so transitions across separate hunks (even adjacent ones) or file boundaries are never reported. Hunk validation captures file and hunk properties once, rejects sparse arrays, duplicate hunk IDs within a file, invalid ranges, and overlapping hunks, and delegates binding, provenance, path, report byte, and work-limit checks to `buildTestpilotLineMap`. Output associations across recorded breaks are capped at 100,000 entries and excess is rejected with `NormalizationError('size_limit')`.

## Limitations

This helper produces contextual mapping evidence only. It does not execute tests, establish test outcomes or adequacy, authenticate caller-supplied test identities, or verify report completeness. It is offline, internal to `@ctr/evidence`, not exported from the package entrypoint, and not wired into the TestPilot runtime or live GitHub checks.

## Rollback

Remove `packages/evidence/src/testpilot-hunk-support-breaks.ts`, `packages/evidence/test/testpilot-hunk-support-breaks.test.ts`, this note, and `.changeset/testpilot-hunk-support-breaks.md`. No runtime, schema, API, or package entrypoint changes depend on this module.
