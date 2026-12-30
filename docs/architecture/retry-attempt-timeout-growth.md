# Retry attempt timeout growth

`compareRetryAttemptTimeoutGrowth` compares caller-normalized snapshots from two
revisions of one repository. Policies are matched by the pair `(policyId,
operationId)`; source revision, path and line identify the location for each
observation. A missing timeout is unknown, while explicit `null` means an
unbounded per-attempt timeout. Finite values require an explicit `ms` or `s`
unit and are converted only when the result is a safe integer. Repository
identifiers follow the envelope checker's identifier format, which excludes `/`.

The validator reports a finite increase and removal of a finite timeout when
both snapshots are complete and both observations are known. It omits equal or
shorter allowances. Missing observations, overflowing conversions and
incomplete snapshots are inconclusive. Duplicate identities, malformed values
and inventories over 1,000 entries are rejected. For a finite increased timeout,
the validator calls `assessRetryTimeEnvelopes` when the new observation includes
attempt count, delay bounds and deadline and both source locations share a path;
the envelope result indicates whether that schedule fits the declared deadline.
An omitted delay maximum yields an unknown envelope result without suppressing
the timeout comparison.

Results use the after revision's source location, are sorted by policy and
operation identity, and carry `static_tool` evidence. Inputs must be bound by the
caller to the reviewed snapshots. The helper does not inspect source, run
requests, attest runtime behavior or choose timeout policy.
