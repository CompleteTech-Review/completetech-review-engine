# Shared retry counter groups

`assessRetrySharedCounterGroups` evaluates a bounded retry allowance when
multiple error classes share a counter. Callers provide the complete error
taxonomy and a set of disjoint counter groups. Each group's retry allowance is
added once, regardless of how many error classes belong to it; one shared
initial attempt is then added to obtain the total attempt bound.

Every declared error class must appear in exactly one group. Groups cannot
contain unknown members, duplicate group identifiers, or a mix of terminal and
retryable classes. A terminal group must have a zero retry allowance. The
caller must provide source coordinates, a positive safe-integer attempt budget,
confirm one shared initial attempt, declare no global clamp, and declare
`resetSemantics: 'no-reset'`. Missing evidence, unsupported semantics,
membership errors, and incoherent classifications yield an inconclusive result.

The result is within budget on an exact fit and exceeds budget when the sum of
the group allowances plus the initial attempt is greater than the declared
budget. Unsafe integer arithmetic yields an inconclusive result. Malformed
normalized shapes, identifiers, source coordinates, and numeric values throw
`invalid normalized input`.

This is an offline calculation over caller declarations. It does not simulate
requests, establish that source evidence was bound to a reviewed revision, or
change runtime retry policy. The singleton-group case has the same bound as
`assessRetryErrorBudgetAllocation` when its independent-counter assumptions
hold. No live integration or runtime behavior is claimed.
