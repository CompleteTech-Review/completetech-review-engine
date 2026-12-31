# Cache refresh concurrency fit

`compareCacheRefreshConcurrencyFit` is an internal, offline bound for explicit groups of cache keys scheduled in the same expiry window. Callers supply independent worker pools with a positive concurrency and either a positive integer per-wave duration in seconds or `null` when that duration is unavailable. Each window names one pool, an expiry horizon in seconds, and one or more groups with positive key counts and source locations.

For each pool and window, the review sums group key counts, computes required waves as `ceil(total keys / concurrency)`, and computes available waves as `floor(expiry horizon / per-wave duration)`. A partial final wave consumes a full wave. It reports the keys beyond the available wave capacity as `shortfallKeys`; equality is within capacity. Every group is included in the observation so reviewers can see which declared demand contributed. Distinct pool IDs and window IDs are evaluated independently.

An absent duration is represented as `null` and produces `duration-missing` without a capacity conclusion. If individually valid key counts sum beyond `Number.MAX_SAFE_INTEGER`, the result is `unsafe-total` and omits a projection. Invalid records, duplicate IDs, unknown pools, non-positive values, and unsafe individual numbers are rejected.

This model assumes the listed groups are synchronized to the same window, each worker refreshes one key per wave, concurrency remains available for the full horizon, and each wave takes the supplied fixed duration. It does not infer hit rates, staggered arrivals, retries, variable service times, worker outages, or scheduling behavior. Results are configuration evidence at `model_inferred`; they do not establish runtime performance or that a refresh scheduler exists.
