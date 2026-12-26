# SpecTrace CI evidence

The SpecTrace manifest already declares business invariant test results at Tier 1.
The JUnit normalizer already produces test cases and the evidence runtime binds
stored artifacts to a review run and head. Neither establishes customer execution
or an association between a test and a business invariant.

`evaluateSpecTraceCi` is an offline component for an authorized, current snapshot
of normalized JUnit reports. Its caller must authenticate the tenant, installation,
repository and full head SHA, verify execution and tier, and supply explicit,
trusted test-index-to-invariant links. Each finding must carry the reviewed head SHA.
The evaluator rejects scope or finding head mismatches and ambiguous links, including
repeated indices for the same report object across entries. It raises a matching finding to `test_reproduced` only for a
failed Tier 1 or 2 test; a passing, skipped or errored case is not reproduction.
It retains stronger existing levels. Names, file locations, parser success and
uploader claims cannot establish an invariant link or execution authority.

The result includes card and summary text. An empty complete snapshot reports no
CI evidence; an incomplete snapshot says it is incomplete. The complete flag must
only be set after all relevant sources have been read successfully at the reviewed
head. The component performs no I/O, persistence or publication.

The companion Action's authenticated upload binding, existing alert and check-run
adaptation, trusted invariant mapping, runtime evidence and integration into the
actual SpecTrace execution and dashboard remain unimplemented. Those boundaries
must be implemented and exercised end to end before this component can support a
live claim. The source-to-level and head-binding rules in
[test normalizers](test-and-coverage-normalizers.md) and the
[review contract](../spec/review.md) still apply.
