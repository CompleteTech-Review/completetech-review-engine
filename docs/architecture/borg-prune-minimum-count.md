# Borg prune minimum count (RecoveryGuard)

`reviewBorgPruneMinimumCount` compares caller-normalized Borg policies with
caller-supplied minimum keep-last counts. Each requirement is matched by the
exact pair `(repository, archiveSelector)`, so identical archive names or
selectors in another repository cannot affect the result.

## Result semantics

- `reduced-below-minimum` means the previous explicit keep-last count met the
  minimum and the proposed count is lower than it. This reports a loss of
  configured guaranteed count; it does not predict a deletion.
- `unchanged` means the proposed count still meets the minimum, including exact
  equality, or explicit unlimited retention remains in place.
- `already-below-minimum` means both known finite counts were already below the
  minimum. It is not a newly introduced reduction finding.
- `unknown` means an input inventory is incomplete, a matching policy is absent
  or ambiguous, or an explicit count cannot be resolved. No winner is selected
  from ambiguous policy combinations.

Inputs are bounded to 1,000 requirements and 1,000 policies per revision.
Counts must be safe integers; identifiers are bounded ASCII strings. Output
ordering is deterministic. Only exact normalized selector identity is matched;
selector meaning, Borg defaults, other retention rules, and interactions among
policy rules are not inferred. Archive contents, future prune behavior, and
actual deletions are not inspected or predicted. No Borg command or external
service is used. Reports, assessments, and findings carry `model_inferred`
evidence.

This helper is internal to `@ctr/evidence`; it adds no runtime wiring.
