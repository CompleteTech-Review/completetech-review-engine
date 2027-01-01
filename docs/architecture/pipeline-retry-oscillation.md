# Pipeline retry oscillation

`projectPipelineRetryOscillation` analyzes caller supplied, normalized Actions run
history through `projectPipelineRunHistory`. It reports each maximal contiguous
success stretch in a run when a failure category (`failure`, `timed_out`, or
`startup_failure`) immediately precedes and follows the stretch. The witness retains
the run, both failing attempt ordinals and conclusions, and every successful attempt
ordinal. Repeated oscillations in one run are reported separately; attempts from
different runs or workflows never combine.

Attempt ordinals must be consecutive. A gap, pending attempt, or completed conclusion
outside the failure and success categories interrupts the candidate. Duplicate
identical rows are handled by the history projector, while conflicting duplicates
remain invalid. Rows for another head and workflows outside the requested inventory
are excluded by that projector.

An observed witness remains positive evidence when the supplied history is truncated,
but its workflow is marked incomplete because more recurrences may be missing. A
history with no witness is `none` only when complete; truncated history with no
witness is `incomplete` and cannot rule out recurrence. This is an offline
classification of recorded conclusions, not a live Actions read, a reproduced
failure, or a change to latest-attempt outcome classification.
