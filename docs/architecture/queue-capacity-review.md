# Offline queue capacity review

`reviewQueueCapacity` compares caller-normalized queue settings with explicit caller-supplied finite limits. The caller supplies one reviewed head SHA, a `settings` array, and a `limits` array. Each record has a queue identity made from `scope` and `name`, a revision string, and a source `location` containing a file and optional positive line. Queue identity uses both scope and name, so queues with the same display name in different scopes remain distinct.

A setting capacity is one of `finite` with a nonnegative numeric value and nonempty unit, `unbounded`, or `unknown`. A limit has a positive finite maximum and a nonempty unit. A finite setting and its limit must use the same unit string. Capacity equal to the maximum is accepted; only a greater value is reported. The function uses no inferred thresholds.

The function rejects malformed inputs, invalid limits, duplicate identities in either array, mixed revisions, and inconsistent finite units. A missing setting, unknown capacity, or setting without a limit is reported as `observation-missing`; a declared unbounded setting with a limit is reported as `unbounded-capacity`; and a finite value above its maximum is reported as `capacity-exceeded`. Findings preserve the relevant source location, queue identity, revision, supplied reviewed head and `model_inferred` evidence level.

This is an offline comparison of caller-provided data. The caller must authorize the inputs, normalize values and units, establish the revision and bind the input to the reviewed head. It does not inspect a queue service, provision capacity, generate load, or establish observed throughput. No finding or lack of finding proves runtime capacity or workload suitability.
