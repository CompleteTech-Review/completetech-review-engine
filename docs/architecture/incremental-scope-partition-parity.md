# Incremental scope and partition parity

`packages/review/test/incremental-scope-partition-parity.test.ts` provides a
small, deterministic, offline test that cross-checks `planIncrementalReview` and
`explainIncrementalReview` against an independent set-intersection oracle.

## What it enumerates

The test iterates over the full Cartesian product of bounded, valid inputs:

- **Commit hash widths**: both supported lengths — SHA-1 (`40` hex characters)
  and SHA-256 (`64` hex characters).
- **Changed paths and legal renames**: empty diff, plain changes, case-sensitive
  siblings (`a.ts` vs `A.ts`), single renames, case-only renames, rename reuse
  (`a.ts -> b.ts` with `c.ts -> a.ts`), rename swaps, shared `previousPath`
  renames, and rename plus disjoint change.
- **Agent inventories**: all-empty scopes, disjoint singletons, case-sensitive
  disjoint scopes, pairwise overlapping scopes, duplicate shared scopes, and
  mixed overlapping/disjoint scopes with unsorted agent IDs.
- **Findings**: empty, closed-only, open-only, and mixed open/closed sets with
  unsorted finding IDs.

## Properties checked

1. **Direct set-intersection oracle**: expected agent membership is computed
   directly by intersecting each agent's literal path set with the union of
   changed and previous paths. Expected per-agent match records (`current` and
   `old` sides) and sorted open-finding verifications are built independently
   without sharing implementation code.
2. **Planner and attribution parity**: both `planIncrementalReview` and
   `explainIncrementalReview` must match the oracle exactly on every case.
3. **Partition additivity**: for every valid case, the agent inventory is split
   across multiple partition schemes (singletons, pairwise asymmetric splits, and
   an empty partition). Recombining the partition outputs must yield the exact
   same agent membership (with no duplicates) and per-agent match explanations
   as the full run.
4. **Finding verification independence**: every partition—including an empty
   agent list or a partition with zero matching agents—must emit the exact same
   open-finding verifications pointing to `headSha`, omitting closed findings.
5. **Input order independence**: reversing changes, agents, scope paths, and
   findings yields identical planner and attribution output for both SHA widths.

## Evidence boundaries

This suite exercises only the offline, pure planning and attribution functions.
It does not prove live orchestration, authorization, tenant scoping, input
completeness, durable history persistence, cross-commit line anchoring, or
resolved/regressed finding detection.
