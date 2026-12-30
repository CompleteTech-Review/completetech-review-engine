# Aggregate output composition through check-run transport

`packages/evaluation/test/aggregate-output-transport.test.ts` traces user-visible review text from `composeConsolidatedReview` through `createAggregateCheckLifecycle` and the real `@ctr/github-app` check-run client into captured JSON. It reuses the controlled `fetch` transport pattern from `annotation-client-roundtrip.test.ts` with a synthetic review App binding and a freshly generated temporary RSA key; authorization headers are never retained and GitHub is never contacted.

## Focused Vitest command

```bash
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/aggregate-output-transport.test.ts
```

## What the replay proves

1. **End-to-end sanitization into captured JSON**: Structured findings, file paths, and summary metadata containing `@mentions`, raw HTML tags and event handlers, Markdown image syntax, external/executable Markdown links, and multibyte Unicode (`界🙂`) pass from the dry-run composer through aggregate completion and the check client. The decoded JSON payloads are verified against independent safety checks (no NUL bytes, no lone UTF-16 surrogates, no active `@mentions`, no raw HTML tags or event handlers, no Markdown image syntax, no external/executable Markdown links, and length within 65,535 Unicode code points).
2. **Boundary and truncation behavior**: Multibyte review text just under 65,535 Unicode code points survives untruncated; oversized composed review bodies are rejected by `ReviewBodyTooLargeError` before any lifecycle or transport request; oversized multibyte `check.output.summary` and `check.output.text` passed to `aggregate.complete` are truncated to 65,535 code points ending with `\n… [truncated]` without splitting surrogate pairs; and annotation messages within 65,535 code points but over 65,535 UTF-8 bytes are rejected by the check client before any annotation or terminal `PATCH` write.
3. **Routing integrity and fail-before-transport checks**: `name`, `head_sha`, `external_id`, and `details_url` survive unchanged across `POST`, annotation `PATCH`, terminal `PATCH`, and the returned record. Mismatched `runId` or `head_sha` values fail in the lifecycle before any request, and unsafe annotation paths (`../escape.ts`) fail in the check client before any annotation or terminal `PATCH`.
4. **Event and conclusion invariants**: The consolidated review event stays `COMMENT` under `composeConsolidatedReview` even when the input requests `state_driven`. Blocked (`changes_requested`) reviews keep `failure`, and `incomplete` reviews with required specialist failure keep `action_required` (even with `failureMode: 'fail_open'`), through the captured terminal `PATCH` payload.

## What this does not prove

This offline replay does not test live GitHub API acceptance, real installation tokens, batch sizing, HTTP retry behavior, or the internal sanitizer implementation. It verifies composition across the dry-run composer, aggregate lifecycle, and check-run client boundaries against the modeled transport.
