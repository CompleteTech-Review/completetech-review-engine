# Offline engine smoke command contract

The command documented in [the evaluation smoke guide](../evaluation/engine-smoke.md)
is exercised as a child process against the checked-in behavioral, markdown, and
readiness corpora. The test checks its exit status and verifies that stdout contains
exactly one JSON report with case totals, aggregate policy results, visible quality
misses, elapsed time, and the supplied budget. A generous maximum permitted budget is
used; the test makes no wall-clock performance assertion and says nothing about hosted
CI timing.

The `engineSmokeMain` contract also covers missing, repeated, malformed, and
over-limit budget arguments. An isolated corpus module stub simulates unavailable
corpus data and verifies that the failure report gives a bounded reason without
including a path or exception text. The runner remains offline and does not access
GitHub, credentials, or another repository. This establishes local command behavior;
it does not wire a required check or prove a hosted CI time budget.
