# Manifest regression matrix policy preservation

`evaluateManifestRegressionMatrix` captures and validates the caller-supplied
`policy` before running `JSON.parse(JSON.stringify(input))`.

## Behavior

- `input` must be a non-null, non-proxy object.
- `input.policy` must be an own, enumerable data property whose value is a
  non-null, non-array object accepted by `evaluationDocumentDigest`.
- Missing, `undefined`, non-object, array, proxy, accessor-backed, and
  non-canonical policy values (including policies with `toJSON` methods or
  field getters) fail closed with `{ status: 'failed', entries: [] }` without
  invoking accessors or `toJSON` hooks.
- After canonical validation, the matrix snapshots and freezes `policy` and
  passes that captured value directly to `comparePrecision` for every
  comparable row. Even if an outer `input.toJSON` hook replaces `policy` during
  serialization, the originally supplied canonical policy is preserved.
- Because the captured policy is always passed explicitly, a missing or
  `undefined` matrix policy can no longer fall through to the standalone
  `comparePrecision` default (`{ version: 1, maxPrecisionDecline: 0 }`).
- A canonical policy object with an unsupported version (for example,
  `version: 2`) keeps the existing fail-closed behavior: each comparable entry
  reports `status: 'missing_evidence'` with `comparison: null`, and the matrix
  returns `status: 'failed'`.

## Unchanged contracts and limits

- Standalone `comparePrecision` keeps its default zero-tolerance policy and
  existing precision comparison formula.
- Repository merge settings and owner-approved versioned regression tolerance
  values are unchanged and remain owner decisions.
- This check validates policy shape and canonical encoding offline; it does not
  authenticate the caller or the policy source.
