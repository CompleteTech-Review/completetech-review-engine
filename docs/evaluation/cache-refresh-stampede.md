# Offline cache refresh stampede review

`reviewCacheRefreshStampede` compares caller-normalized concurrent misses under a before and after refresh policy. The input contains one bounded key inventory, a policy and cache scope for each side, and explicit per-key caller counts, process assignments, and source witnesses on both sides.

## Calculation

- Policies are `shared-refresh` (one origin request for a nonempty key), `per-process` (one per assigned process with callers), and `per-caller` (one per concurrent caller). Empty demand yields zero under all policies.
- Each key is calculated independently. Process assignments are never combined across keys. A key identity may occur only once in an inventory; process IDs may occur only once per key and side. Before and after assignments can differ, allowing caller redistribution to be represented directly.
- When a side's policy needs process counts, that side's assigned caller sum must equal its explicit concurrent caller count. Otherwise that key reports `assignments-incomplete` without request totals.
- Observations report the key, before and after cache scopes, before and after projected origin request counts, any positive increase, source witness, and `model_inferred` evidence level. Results sort by key, so inventory order does not change output.
- Inputs allow at most 1000 keys and 1000 process assignments per key. Identities use `^[A-Za-z0-9][A-Za-z0-9_.:-]*$` and are at most 128 characters. Source file names are at most 1024 characters; optional line numbers are positive safe integers. Malformed, duplicate, oversized, or unexpected data throws a fixed error without echoing input.

## Evidence limits

This is a model-only projection from normalized configuration and supplied concurrent demand. A scope change is shown on each key observation; the model does not prove that cache instances share state, that callers actually overlap, or that an origin request occurred. Counts are not observed traffic, rates, latency measurements, or load-test results. Missing process attribution blocks per-process comparison rather than being estimated. The evidence ceiling is `model_inferred`.
