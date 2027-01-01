# TestPilot changed hunk redundancy

`buildTestpilotHunkRedundancy` is an internal offline projection over identified changed hunks and independently attributed per-test coverage reports. For each hunk it partitions the supplied observations into changed lines covered by zero tests, exactly one distinct test, multiple distinct tests, and unknown instrumentation. Sole-test and shared ranges retain their sorted test IDs. Explicit zero-hit observations are zero-test coverage; missing instrumentation, absent report files, and an empty report set remain unknown and include the applicable report IDs where available.

The projection calls the existing hunk attribution validation and line map, preserving hunk identity, validating repository/head bindings, and reconciling changed and covered totals. It uses range boundaries, never expands the projection into individual lines, and rejects more than 100,000 emitted ranges with `NormalizationError('size_limit')`. Repeated observations from one test count once, and adjacent hunks remain separate.

These are only the supplied coverage observations. The result is marked `model_inferred` and `executionClaimed: false`; it does not claim tests ran, establish report completeness, or connect to live TestPilot collection. The module is not exported from the package entrypoint.
