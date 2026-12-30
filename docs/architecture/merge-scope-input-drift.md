# Merge-group scoped input drift

Before `createMergeGroupScopedExecution` dispatches agents selected from a changed tree, the reuse coordinator now compares the completed PR result's base SHA, effective policy digest and review-input digest with the independently supplied merge-group inputs. Any one of these differences returns the existing `full` plan. Matching comparison context digests do not authorize dispatch when one of these source inputs drifted. The guard runs before specialist callbacks and check publication.

Offline tests exercise each input difference on its own and verify that no specialist callback or check writer method runs. They also retain the scoped changed-tree rename case when all inputs match. Existing coverage retains unresolved reuse when unchanged scopes cannot establish reuse across a changed tree, and equal-tree publication when all inputs match.

This change does not authenticate GitHub deliveries, establish source provenance or digest completeness, execute a full review, reconcile scoped results with prior findings, or publish checks for changed trees. Those remain caller and runtime integration responsibilities. The tests use synthetic source data and an in-memory writer; live GitHub behavior and trusted input capture remain unverified.
