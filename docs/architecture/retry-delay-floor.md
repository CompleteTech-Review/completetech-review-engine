# Retry delay floor

`@ctr/evidence` can check normalized retry schedules against explicit minimum
wait requirements per error class. `assessRetryDelayFloors` is an internal,
deterministic offline check over caller-normalized millisecond bounds following
the input limits and evidence conventions in
[retry-after-budget](retry-after-budget.md).

## Supported inputs

`assessRetryDelayFloors` accepts `{ schedules, requirements }`:

- Each `schedule` provides:
  - `id`: normalized identifier. Multiple error classes may reference the same
    schedule ID.
  - `source`: optional normalized `{ repository, revision, path, line }`
    reference.
  - `entries`: optional array of up to 1000 per-ordinal wait bounds:
    - `ordinal`: positive safe integer (1-based retry ordinal).
    - `minDelayMs`: effective lower wait bound in milliseconds, including
      already resolved jitter.
    - `maxDelayMs`: effective upper wait bound in milliseconds, including
      already resolved jitter.
- Each `requirement` provides:
  - `policyId`: normalized identifier.
  - `errorClass`: normalized identifier declared explicitly by the caller.
  - `scheduleId`: optional identifier referencing a schedule.
  - `terminal`: optional boolean. When `true`, the error class is treated as
    terminal (not retried) and no delay floor check applies.
  - `minWaitMs`: caller-declared minimum wait before retrying that error class,
    in milliseconds.
  - `source`: optional normalized `{ repository, revision, path, line }`
    reference.

Both `schedules` and `requirements` are capped at 1000 items.

## Evaluation rules

1. Output is ordered deterministically by `(policyId, errorClass)` and then by
   numeric `ordinal` (followed by any unreferenced ambiguous schedule IDs in
   code-unit order). Input order does not change the result.
2. Duplicate `(policyId, errorClass)` keys, duplicate `schedule.id` values, and
   duplicate `ordinal` values within a schedule are reported as
   `status: 'unknown'` with `reason: 'ambiguous-identity'`.
3. Terminal requirements (`terminal: true`) return `status: 'terminal'` even if
   schedule evidence or `minWaitMs` is absent.
4. Non-terminal requirements missing `source` or a valid non-negative safe
   integer `minWaitMs` return `status: 'unknown'` with
   `reason: 'missing-evidence'`.
5. Missing `scheduleId`, unknown schedule references, missing schedule `source`,
   missing or empty `entries`, or missing/invalid entry bounds return
   `status: 'unknown'` with `reason: 'missing-schedule-evidence'`.
6. Entries with `minDelayMs > maxDelayMs` return `status: 'unknown'` with
   `reason: 'invalid-range'`.
7. For valid bounds compared against `minWaitMs`:
   - `maxDelayMs < minWaitMs` returns `status: 'guaranteed-too-early'`.
   - `minDelayMs < minWaitMs <= maxDelayMs` returns
     `status: 'may-retry-too-early'`.
   - `minDelayMs >= minWaitMs` returns `status: 'meets-floor'`. Equality with
     the minimum satisfies the floor.
8. Diagnostics preserve `policyId`, `errorClass`, `scheduleId`, and `ordinal`
   when present, copy `requirementSource` and `scheduleSource` defensively,
   and report `shortfallMinMs = max(0, minWaitMs - minDelayMs)` and
   `shortfallMaxMs = max(0, minWaitMs - maxDelayMs)`.

Malformed batch inputs (non-object root, non-array collections, more than 1000
schedules/requirements/entries, invalid identifiers, invalid source metadata,
or non-positive integer ordinals) throw `invalid normalized input`.

## Limits

- This module accepts only caller-normalized effective lower and upper bounds.
  It does not simulate randomness, resolve jitter distributions, or infer
  provider wait requirements from HTTP status codes.
- Output is versioned `static_tool` evidence and does not claim runtime retry
  behavior, sandbox execution, tests, drills, or load tests ran.
- It remains internal and is not exported from `@ctr/evidence`.
- Callers remain responsible for binding normalized schedules, requirements,
  and source references to the reviewed snapshot.
