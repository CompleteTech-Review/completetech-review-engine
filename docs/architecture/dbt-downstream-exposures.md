# dbt downstream exposure projection

`projectDbtDownstreamExposures` consumes caller-decoded, normalized exposure records, model nodes, source records, and explicit changed source IDs. It follows exposure `depends_on.nodes` references through model `depends_on.nodes` edges and reports each declared exposure/source match once. Paths include the exposure ID, source ID, and a deterministic witness through the graph; for multiple routes, sorted IDs select the first route. Direct exposure-to-source dependencies are supported. Other resolved resource types are not traversed.

Missing nodes, disabled models, cycles, and missing dependency arrays produce diagnostics and set `complete` to false. Traversal is bounded to 10,000 steps per exposure and output to 2,000 exposure/source pairs. Inputs are capped at 5,000 combined nodes, sources, and exposures (and 5,000 changed source IDs), with 20,000 dependency edges. Invalid or duplicate IDs and changed IDs absent from the source inventory are rejected. A bounded result can contain discovered paths alongside diagnostics.

Every path is labeled `model_inferred`. This projection describes only supplied metadata. It does not run dbt, inspect SQL, query data, or establish actual dashboard traffic, execution, or source access. It is separate from classification labels and source freshness.
