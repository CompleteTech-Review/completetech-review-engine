# Offline retry backoff reduction comparison

`compareRetryBackoffReductions` compares caller-normalized policy inventories for
the base and reviewed head. It reports a shorter initial wait and a lower maximum
backoff independently, with the old and new value, unit, policy identity, and both
source coordinates. It compares only policies with the same explicit identity,
resolved defaults, retry capability, delay strategy, and unit. A policy configured
for one total attempt cannot retry, so changes to its delay values are suppressed.

Both inventories must be complete. Missing retained policies, absent source or
delay evidence, unresolved defaults, and strategy or unit changes are inconclusive.
Durations must be nonnegative safe integer values, and each initial wait must not
exceed its maximum backoff. Invalid ranges are inconclusive; malformed normalized
record shapes and unsafe source coordinates are rejected. Duplicate identities
make the comparison inconclusive. The caller must normalize changed units before
comparison and bind identities, values, and source coordinates to the reviewed
snapshots. No defaults are inferred by this helper.

This is static configuration evidence only. It does not inspect runtime behavior or
live scheduling and makes no claim about retry counts beyond suppressing policies
that cannot retry, error classification, total time budgets, or observed execution.
Parsing, authenticated source binding, and integration into review output remain
the caller's responsibility. The result does not establish that a production
schedule changed or that any retry occurred.
