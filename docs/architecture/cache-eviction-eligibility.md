# Offline cache eviction eligibility review

`reviewCacheEvictionEligibility` joins caller-normalized capacity observations, classified current and proposed eviction modes, and a complete inventory of key families with expiry coverage. It groups records by environment and resource and returns deterministic version `1.0.0` observations with `model_inferred` evidence. Family names are used only to validate inventory uniqueness and never appear in output.

## Input and interpretation

- Each scope has one capacity state (`bounded`, `unlimited`, or `unknown`), one policy record, and one family inventory. Policy modes are explicitly classified as `expiry-only`, `capacity-based`, `no-eviction`, or `unknown`.
- Every inventory states whether it is complete. Each family is classified `expiring`, `non-expiring`, or `unknown`; an empty complete inventory is distinct from missing or incomplete inventory.
- A bounded capacity with a proposed capacity-based policy is eligible for eviction. A bounded capacity with expiry-only policy is eligible only when at least one inventoried family expires. Explicit no-eviction and unlimited capacity have distinct outcomes.
- A transition to expiry-only with a complete inventory containing no expiring families is flagged separately. An unchanged expiry-only policy with no expiring families reports no eligible entries without labeling a policy change.
- Missing capacity, policy, or inventory; incomplete inventories; unknown capacity, mode, or family expiry produce evidence gaps and an `evidence-incomplete` result. Unknown values are never treated as safe or eligible.

Inputs are bounded to 1000 records per collection and use validated, non-secret identifiers and source coordinates. Duplicate scope records and duplicate family identifiers are rejected with a constant error. Output includes scope, aggregate family counts, source references, evidence gaps, policy modes, and the evidence level; it omits family names and key contents.

## Limits

This offline model does not parse vendor configuration, establish that supplied observations are complete or authoritative, infer vendor defaults, predict runtime pressure, or prove that a cache is currently full or that eviction will occur. `bounded` is a caller-classified capacity observation, not a numeric capacity comparison. Callers must bind inputs and references to the reviewed configuration. No cache vendor, live environment, or load test was exercised.
