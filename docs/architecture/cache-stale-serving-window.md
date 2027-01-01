# Offline cache stale-serving window review

`reviewCacheStaleServingWindow` compares caller-normalized cache freshness and stale-serving settings with explicit maximum object ages, grouped by `(environment, resource)`. Durations are positive safe integer seconds. Each reported conclusion has `evidenceLevel: 'model_inferred'`.

## Model

- `freshness` is the finite lifetime from the assumed time the object is written until expiry, or is explicitly `disabled` or `unknown`.
- `staleWhileRevalidate` and `staleIfError` are optional. Omitted means no explicit setting was supplied; it is distinct from `{ state: 'disabled' }` and `{ state: 'unknown' }`.
- Each configured stale window is an alternative allowance after expiry. For each mode independently, the maximum age is `freshness seconds + that mode's stale seconds`. The two stale windows are never added to each other.
- A finite maximum age requirement is compared with the calculated age. Equality reports `at-limit`, a greater age reports `over-limit`, and a smaller age reports `within-limit`.
- A non-finite freshness prevents stale-mode arithmetic. Disabled and unknown settings, missing counterparts, and conflicting settings or requirements have separate observations.
- Addition is checked against `Number.MAX_SAFE_INTEGER`; overflow reports `duration-overflow` without producing an unsafe total.

## Input and evidence

Callers normalize source configuration and requirements before invoking the helper. Each setting and requirement carries a source file and optional one-based line. Input arrays are limited to 1000 entries, identities to 128 characters, and source file names to 1024 characters. Invalid values throw a constant error without echoing raw input.

The clock assumption is that freshness duration starts at object write time and stale allowances start at the exact expiry boundary. No clock skew, refresh latency, or request timing is modeled. The `model_inferred` ceiling means these are arithmetic conclusions from caller-provided declarations; they do not establish runtime behavior, actual object ages, or observed traffic.

## Limits

This is an internal offline helper. It does not read cache contents, change eviction policy, parse vendor configuration, validate caller provenance, or make claims about observed traffic. A caller must supply the effective normalized settings and the applicable maximum-age requirement.
