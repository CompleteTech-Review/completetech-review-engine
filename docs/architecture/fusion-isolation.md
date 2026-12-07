# Strict offline fusion isolation

<!-- ctr-key: CTR-E15-F27-T03 -->

This is the bounded replacement component for [#1240](https://github.com/CompleteTech-Review/completetech-review-engine/issues/1240),
under parent [#596](https://github.com/CompleteTech-Review/completetech-review-engine/issues/596).
The [approved task](../../planning/manifest.yaml) requires dedicated calls for
agents 09/10/11 and every mandatory agent; CTR-REQ-024 requires conforming manifests
and per-agent attribution. Under the
[replacement contract](../spec/replacement-contract-v1.md), this component validates
the isolation property only. It does not reconstruct unavailable specification
sections or implement the parent's dedicated-call outcome.

## API and input contract

[`validateFusionIsolation(candidate: unknown, mandatory: unknown)`](../../packages/core/src/fusion-isolation.ts)
is a pure, infrastructure-free validator. Both arguments must be explicitly
supplied as non-Proxy arrays. The candidate contains 2–30 distinct keys; the complete resolved
mandatory list contains 0–64 distinct keys. An explicit empty mandatory list means
the caller has resolved no mandatory agents; omission is invalid.

Keys follow the existing V1 manifest schema in
[`agent.ts`](../../packages/core/src/agent.ts): 2–64 lower-case ASCII bytes, first
character `[a-z0-9]`, remaining characters `[a-z0-9-]`. The exact expression is
`^[a-z0-9][a-z0-9-]{1,63}(?![\s\S])`. Its absolute end assertion rejects a trailing
newline. Digits, repeated hyphens and trailing hyphens remain syntactically valid,
as in the V1 manifest schema. The validator does not trim, change case, coerce,
resolve display names/catalog numbers/aliases, or verify catalog membership or
manifest installation. Callers must resolve identities to canonical registry keys
before validation. Syntactically valid `09`, `dataguard`, `data--guard` and
`data-guard-` are distinct keys, not aliases for the protected `data-guard` identity.
The helper performs no alias, catalog or registry identity resolution.

Each list is bounded before its entries are read. Every entry must be an own data
property containing a primitive string. Duplicates, holes, inherited entries and
accessors are rejected. All Proxy containers, including ordinary transparent,
throwing and revoked proxies, are rejected up front using Node's built-in
`util.types.isProxy`. Caller array iterators, entry getters and proxy reflection
traps are not invoked; array metadata is not membership. Unexpected reflection
failures produce fixed rejection codes. No external dependency or application
integration is added.

The validator snapshots and validates both complete lists before checking any
isolation exclusion or returning `allowed: true`. Canonical candidate keys
`data-guard`, `threat-sentinel`, and `trust-keeper` are always rejected, including
when the mandatory list is empty. These are catalog agents 09, 10 and 11 in
[`agent-catalog.ts`](../../packages/core/src/agent-catalog.ts). Any other candidate
key that intersects the caller's resolved mandatory list is also rejected.

`FusionIsolationResult` is a discriminated union:

```ts
type FusionIsolationResult =
  | { readonly allowed: true; readonly members: readonly string[] }
  | { readonly allowed: false; readonly reason: FusionIsolationRejectionReason };
```

A successful result and its detached `members` array are frozen; candidate order
is preserved. A future consumer must use `result.members` rather than re-reading
the caller's candidate array. Neither caller array is frozen or changed. Each
rejection reason has a shared frozen result containing only `allowed: false` and `reason`.
Diagnostics never echo keys, positions, malformed values or caught exception text.

| Reason              | Meaning and precedence                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `invalid-candidate` | Candidate is absent or fails the array, bound, key, uniqueness or own-data-entry contract.            |
| `invalid-mandatory` | Candidate is valid, but mandatory input is absent or fails its contract.                              |
| `protected-agent`   | Both lists are valid; candidate contains any protected key, including a key also in mandatory policy. |
| `mandatory-agent`   | Both lists are valid and candidate contains a caller-mandatory key, without a protected key.          |

```ts
validateFusionIsolation(['clean-code', 'test-pilot'], []);
// { allowed: true, members: ['clean-code', 'test-pilot'] } (detached and frozen)
validateFusionIsolation(['data-guard', 'test-pilot'], []);
// { allowed: false, reason: 'protected-agent' }
validateFusionIsolation(['clean-code', 'test-pilot'], ['clean-code']);
// { allowed: false, reason: 'mandatory-agent' }
validateFusionIsolation(['clean-code', 'test-pilot'], undefined);
// { allowed: false, reason: 'invalid-mandatory' }
```

## Trust limits and remaining parent criteria

The caller must obtain complete, authentic mandatory policy from trusted policy
resolution before using this result. The validator cannot detect a well-formed but
incomplete or forged mandatory list. It neither establishes actor authority nor
checks policy provenance, manifest installation, fusion eligibility, low-risk
context, routing, budget admission, model execution, usage/finding attribution or
dedicated calls. Passing isolation is one necessary check, not permission to execute.
No caller, scheduler, provider, runtime integration or side effect is added here.

Parent #596 remains open for dedicated scheduling and integration with the
supported fusion executor under #594. Required work must remain dedicated and
actually execute, with per-agent findings/usage attribution, mandatory routing,
policy authorization, budgets and required-stage failure handling preserved.
Neither this pure function nor offline fixtures establish these outcomes.

The repository Vitest cases specify protected and mandatory positions, valid
disjoint lists, malformed/omitted/duplicate/sparse/oversized inputs, no coercion,
Proxy rejection without trap calls, full-list validation, immutable detached
results and fixed diagnostics. Focused
native Node probes are bounded local evidence only. Integration still requires
pinned core compiler checks and unchanged normal `pnpm verify`, two independent
fresh-context zero-finding reviews of the final source, required CI on the actual
published head, resolved threads, protected merge and green resulting `main`.
Rollback removes the export, module, tests, note and changeset after checking later
callers; no persisted data or runtime migration is introduced.
