# Offline queue capacity regressions

`compareQueueCapacityRegressions` accepts base and head snapshots plus one shared inventory of explicit limits. Each snapshot has one declared revision, and every setting in that snapshot must carry that same revision. A queue is identified by the pair `(scope, name)`. Duplicate identities are rejected within either snapshot and within the limit inventory.

Settings are caller-normalized as finite values with units, explicitly unbounded, or unknown. Each setting and each supplied limit retains its source file and optional positive line. A finite capacity must use the exact unit string named by its limit. Limits are positive finite values; equality is within the limit. The comparator does not choose thresholds.

Diagnostics distinguish a newly exceeded finite limit, a newly unbounded setting, a persistent finite overage, and a persistent unbounded setting. Missing or unknown head capacity is uncertain. If head exceeds a limit but prior capacity is missing or unknown, the result says prior capacity is uncertain instead of asserting a regression. Queues present without a corresponding explicit limit receive a `limit-missing` diagnostic. Inputs are capped at 1,000 settings or limits per inventory and identity/source strings have fixed size bounds.

The `model_inferred` evidence level is the ceiling: these are comparisons of caller-provided configuration snapshots. Callers must select appropriate limits, normalize units and bind each snapshot to its revision. This module does not read a queue service, measure throughput, run load, infer workload suitability, or make CI claims.
