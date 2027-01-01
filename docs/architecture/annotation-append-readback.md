# Annotation append readback reconciliation

`reconcileAnnotationAppendReadback` in `packages/review/src/annotation-append-readback.ts` provides a pure, offline reconciliation decision after an uncertain aggregate annotation append. It does not perform network I/O, resend annotations, update the check run, or change `createAggregateCheckLifecycle`.

## Inputs

The caller supplies:

- `intent`: the original frozen append intent (`runId`, `headSha`, `checkRunId`, `name`, `externalId`, and non-empty `annotations`).
- `check`: the matching in-progress `CheckRunRecord` identity (`id`, `name`, `headSha`, `externalId`, `status === 'in_progress'`, `conclusion === null`, and an HTTPS `detailsUrl` for `/dashboard/runs/<runId>`).
- `prior`: the known complete annotation inventory recorded before the append (`complete: true`, `checkRunId`, `headSha`, `annotations`, and optional `expectedCount` / identity fields).
- `readback`: an independently supplied complete readback inventory after the uncertain append with the same binding rules.

## Decision rules

- Verify the same run ID, lowercase 40-character head SHA, aggregate check name (`CompleteTech Review`), `run:<runId>` external ID, check run ID, in-progress status, `null` conclusion, and matching dashboard run URL.
- Build multisets over all five `CheckRunAnnotation` fields (`path`, `start_line`, `end_line`, `annotation_level`, `message`) so identical diagnostics are tracked with exact multiplicity and ordering does not affect equality.
- Return `append_present` (`reason: 'exact_inventory_match'`) **only** when the readback multiset equals `prior + intent` exactly.
- Return `unresolved` for:
  - `invalid_input` or `invalid_intent` (malformed containers, empty intent, invalid identity fields, or invalid intent annotations);
  - `ambiguous_identity` (mismatched run, head, external ID, check ID, name, details URL, or non-in-progress check state);
  - `incomplete_read` (`complete !== true` or `expectedCount !== annotations.length`);
  - `invalid_annotation` (malformed entries in prior or readback inventories);
  - `conflicting_extras` (unexpected entries, higher multiplicity than expected, or a changed field at unchanged count);
  - `partial_batch` (some intended entries present alongside all prior entries, with others missing);
  - `inventory_mismatch` (missing prior entries or only prior entries observed).

## Safety and offline boundary

- The function never infers absence from counts alone, never authorizes an automatic resend, and never mutates caller inputs.
- Returning `append_present` is a reconciliation observation over supplied inputs, not proof of live GitHub state or authorization to bypass durable intent, locking, or completion checks.
- Offline Vitest coverage (`packages/review/test/annotation-append-readback.test.ts`) exercises 51 and 101 entries, identical diagnostics, reordered observations, changed messages and fields at unchanged count, partial batches, conflicting extras, incomplete reads, ambiguous identities, malformed entries, and input immutability.
- Durable intent persistence, provider readback transport, cross-process locking, worker wiring, and live GitHub verification remain open work for maintainers.
