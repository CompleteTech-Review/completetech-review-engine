# dbt snapshot retention lag

`reviewDbtSnapshotRetentionLag` accepts bounded, caller supplied snapshot and source records. A snapshot names upstream dbt source `unique_id` values explicitly, declares its maximum collection gap, and states whether its schedule is dynamic. Each source supplies a known retention duration. Assessments match exact IDs and are emitted once per declared snapshot/source pair, with both source locations.

Fixed durations use milliseconds, seconds, minutes, hours, days, or weeks and are converted to exact integer milliseconds before comparison. A gap shorter than retention is `fits`; equality is `boundary`; a longer gap is `exceeds` and reports the positive millisecond deficit. Calendar months and years are not converted to fixed durations. Missing lineage, an unknown source, missing duration, or a dynamic schedule is `inconclusive`.

The input limit is 1,000 snapshots and 1,000 sources, with at most 1,000 source IDs per snapshot. The helper does not parse dbt projects, run dbt, inspect source records, establish schedule behavior at runtime, or claim records were lost. Results are capped at `model_inferred` and describe only the supplied inputs.
