---
'@ctr/evidence': patch
---

Add package-private `detectTestpilotTestSubstitution` helper to compare two caller-authorized per-test coverage report sets across heads of one repository using explicit one-to-one source line correspondences, distinguishing disjoint test substitution from retained coverage, uncovered lines, missing instrumentation, and incomplete inventories.
