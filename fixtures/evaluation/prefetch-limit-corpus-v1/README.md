# Prefetch limit evaluation corpus (v1)

Versioned synthetic fixtures replayed offline through `reviewQueueConsumerPrefetch` in `packages/evidence/test/prefetch-limit-corpus.test.ts`. No broker connection or live infrastructure is used.

## Cases and labels

Each case in `corpus.json` carries an independently authored `expected` label derived by hand from `prefetch * concurrency * replicas` under explicit `per-consumer` semantics.

- **Determinate cases** (scored for precision and recall):
  - `replica-growth-crosses-limit`: unchanged prefetch of 12 with concurrency 2 grows from 2 replicas (`48 <= 50`) to 3 replicas (`72 > 50`). Expected: one `capacity-newly-exceeded` observation (`model_inferred`).
  - `exact-equality-at-limit`: `8 * 2 * 3 = 48 == 48`. Expected: no observations.
  - `reduced-prefetch-stays-within-limit`: prefetch drops from 15 (`60 > 40`) to 8 (`8 * 2 * 2 = 32 <= 40`). Expected: no observations.
  - `same-queue-name-separate-scopes`: queue name `jobs` exists in both `alpha` (`4 * 2 * 4 = 32 > 24`) and `beta` (`4 * 2 * 3 = 24 == 24`). Expected: one `capacity-newly-exceeded` observation attributed strictly to `alpha/jobs`; `beta/jobs` produces no observation.
- **Unknown cases** (reported separately, excluded from precision/recall):
  - `unknown-replica-multiplicity`: `after.replicas` is `unknown`. Expected: `incomplete-topology` with `derivedMaximum: { kind: "unknown" }`.
  - `unsupported-channel-semantics`: `after.prefetch.semantics` is `per-channel`. Expected: `non-comparable-semantics` with `derivedMaximum: { kind: "unknown" }`.
- **Rejection cases** (must throw before returning observations):
  - `mixed-revisions-after-and-limits-rejected`: `after` and `limits` carry different revisions.
  - `mixed-units-rejected`: `after.prefetch.unit` (`bytes`) differs from `limits[0].maximum.unit` (`messages`).

Every observation label checks `code`, `queue`, `consumer`, `replica`, `revision`, `file`, `line`, `headSha`, `evidenceLevel`, `derivedMaximum`, and `beforeDerivedMaximum` when present.

## Local Vitest command

Run the corpus replay test with a single worker from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/prefetch-limit-corpus.test.ts --maxWorkers 1
```
