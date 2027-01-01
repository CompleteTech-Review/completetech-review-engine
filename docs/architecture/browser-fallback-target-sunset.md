# Browser fallback target sunset

`assessBrowserFallbackTargetSunset` identifies caller-supplied explicit
primary/fallback feature pairs whose fallback branch becomes unnecessary across
every declared browser target solely because the supported target list shrinks.
It delegates feature support lookups to `checkBrowserSupport` against a single
pinned offline support table and keeps results internal to `@ctr/evidence`.

## Classification rules

Each pair is classified into one of three disjoint buckets:

- **`sunset`** (`target-list-shrink-sunset`): both target lists are complete and
  non-empty, a pinned table revision is present and matches
  `expectedTableRevision` when supplied, at least one removed target witnesses a
  definite primary `unsupported` gap covered by a definite fallback `supported`
  entry, and every remaining target in `afterTargets` has confirmed primary
  `supported`. Witnessing removed targets are returned in
  `formerTargetWitnesses` per pair/use site.
- **`retained`**:
  - `surviving-primary-gap`: at least one remaining target in `afterTargets`
    still has a definite `unsupported` primary.
  - `fallback-never-covered-gap`: no remaining target has a primary gap or
    uncertainty, at least one removed target had a definite primary gap, and
    every removed gap had a definitely `unsupported` fallback (the fallback
    never worked for any removed gap).
  - `no-removed-target-witness`: no removed target had a primary gap (or the
    target list did not shrink in a way that creates a witness).
- **`uncertain`**: kept separate whenever target lists are incomplete or empty,
  the table or its revision is missing, `expectedTableRevision` does not match,
  a remaining target has `partial`, flagged (`support-flags`), or `unknown`
  primary support (including missing or conflicting table entries), or no
  witness exists and a removed target has uncertain primary/fallback support.

## Input bounds

- Up to 1,000 pairs per call, with unique valid identifiers.
- Up to 1,000 targets in `beforeTargets`, up to 1,000 in `afterTargets`, and up
  to 1,000 unique targets across their union (repeated exact `(browser, version)`
  tuples are deduplicated after validation).
- `pairs.length * Math.max(1, unionTargets.length)` is bounded to 10,000.
- Sparse arrays, malformed identifiers/paths/line numbers, invalid support
  statuses, and invalid table entries throw `Error('invalid normalized input')`.
- Caller source and target objects are snapshotted into output objects.

## Evidence limitations

- Outputs carry `evidenceLevel: 'static_tool'` and are static evidence for human
  review only; this module never removes or edits application code.
- It does not infer fallback branches from source code, run Browserslist, fetch
  or update support tables, verify input provenance, or execute browsers.
- Confirmed `supported` entries reflect only the supplied pinned table and do
  not prove runtime behavior, polyfill presence, or feature-detection correctness.
