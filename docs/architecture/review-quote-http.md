# Pre-run review quotes over HTTP

For #465 (`CTR-E14-F02-T02`, `CTR-REQ-032`), the [snapshot formula](review-unit-formula.md)
and [offline admission parity tests](quote-admission-parity.md) already covered
the changed-line arithmetic. The API now returns that calculation with a monetary
estimate when a server supplies `buildApp({ config, authorization, reviewQuote })`.
Omit `reviewQuote` to disable the route (404). Isolated SQLite mode rejects
the option. The standard entry point supplies no quote ports.

## Request and response

Send `POST /review-runs/quote` with the tenant UUID in `x-tenant-id`, session
credentials and CSRF proof for the configured verifier. The JSON body has a
1 KiB limit and exactly three fields. Query parameters are refused.

| Field          | Value                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------- |
| `repositoryId` | Lowercase internal repository UUID                                                       |
| `headSha`      | Expected commit, 40 lowercase hexadecimal characters                                     |
| `preset`       | Explicit key of up to 63 lowercase letters or digits, with single hyphens between groups |

A 200 response uses `Cache-Control: no-store`. It includes the three selectors,
the server's `snapshotId` UUID and these fields.

- `formulaVersion`, `additions`, `deletions`, `presetDepthFactor` and `reviewUnits`
  are the complete frozen calculation from `calculateSnapshotReviewUnitsV1`.
  The mixed fixture used by both the API and worker tests has seven additions,
  three deletions and a synthetic factor of two, yielding 20 units.
- `expectedCostMicros` counts millionths of the supplied `currency` (three
  uppercase ASCII letters). The estimator must supply a nonnegative safe integer,
  including for an empty diff. Negative zero is invalid. No currency, price or
  factor is inferred. The estimator owns currency validity and pricing.

## Server responsibilities

The [shared session check](authorization-boundary.md) authenticates the actor,
matches the tenant and commits the session audit before the handler runs.
The injected [quote ports](../../apps/api/src/review-quote-route.ts) are
read-only. They must honor cancellation and provide current authoritative data.

1. `authorize` must explicitly confirm CSRF and current quote access for the
   verified tenant and actor (type and ID), repository, head and preset.
   The session audit covers only the shared decision. The server supplying
   this check owns any additional authorization audit.
2. `resolveInputs` must bind that same target to a unique immutable snapshot,
   its per-file counts, the current head and the applicable depth factor.
   Refuse unavailable or ambiguous matches. A changed capture needs a new ID.
3. `estimate` receives the target, snapshot ID and v1 calculation. Its result
   must bind the cost to every one of those values. The route checks access
   again and reads fresh inputs after estimation. It compares snapshot identity
   and all formula fields, even when two sets of counts yield the same total.

Malformed requests receive 400. Denied access receives 403. A stale head or
changed snapshot or calculation receives 409. Missing authorities, mismatched
bindings, invalid amounts, overflow, failed reads and timeouts fail closed with 503. The route has a 30-second deadline. Errors omit port details.

## Offline limits

[Fastify injection tests](../../apps/api/test/review-quote-route.test.ts) use
synthetic authorities. Rechecking catches observed drift but cannot lock a
head or policy. Admission must independently verify the same snapshot and
formula inputs against trusted state and request a fresh quote on change.
A client response conveys no authority to run or spend.

The owner still needs to approve grants, preset mappings and commercial pricing.
Integration owners must supply live authorities and verify end-to-end agreement
with admission. This route performs no quote persistence, reservation, execution
or publication. Live GitHub, billing, dashboard and check delivery remain untested.
