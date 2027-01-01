# TestPilot coverage handoffs

`buildTestpilotCoverageHandoffs` is a private, offline comparison in `@ctr/evidence`. It reports unchanged source spans whose mapped lines are covered on both explicitly bound repository heads, while the previous and current covering test identity sets are disjoint. The result is contextual evidence: it does not infer a test outcome, authorize skipping checks, run tests, or call GitHub.

## Inputs and matching

The caller supplies separate repository and head bindings plus independently attributed per-test coverage reports for each head. Both bindings must name the same repository and different valid immutable lowercase 40- or 64-character head SHAs. Existing `buildTestpilotLineMap` validation applies to report format, provenance, per-test attribution, report identities, byte limits, and head binding.

The caller also supplies `mappings`, each pairing a previous and current repository-relative path and inclusive line span. Each pair must have the same number of lines, representing a line-for-line correspondence the caller has verified as unchanged source. Mappings may shift line numbers or paths. Overlapping spans on either side are rejected because they make the correspondence ambiguous; adjacent spans are allowed. Test identities are considered stable only by exact `testId` equality across the two reports.

The mapped source spans become the changed ranges passed to `buildTestpilotLineMap` for each head. This limits the comparison to the explicitly matched source. Coverage is normalized as compressed ranges, then intersected in mapped offsets without enumerating source lines. A result is emitted only where both sides have at least one covering test and no identity occurs on both sides. Missing report records, uninstrumented lines, uncovered lines, and one-sided coverage therefore do not count as handoffs. Adjacent results merge only when both coordinates and both sorted identity sets continue unchanged.

Output ordering is deterministic across report and mapping input order. `handoffLines` counts corresponding source lines once per emitted handoff span. Mapping count and the existing line-map limits bound input and output work.

## Limits

The helper cannot establish that source mappings are correct, test IDs refer to the same tests over time, reports are authentic or complete, or a test passed. A trusted caller must establish those facts and revalidate the heads before using the result. This module is not exported from the package entrypoint and is not wired into the TestPilot runtime or a skip-check decision.
