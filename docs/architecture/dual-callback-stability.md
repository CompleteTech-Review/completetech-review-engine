# Callback stability in the independent dual smoke runner

Before the first selection, `runIndependentDualSmoke` captures both `select` and
`turn` with the original input as `this`. Reassigning either property during the
run cannot redirect a later check or the sibling turn.

The runner asks the original selector for fresh canonical selections at each
checkpoint. Sequential runs check before deep, before verifier and after verifier
settles. Concurrent runs check before dispatch and after both turns settle.

Reversing the same pair preserves the votes. A changed vendor aborts the run
before consensus, even if the new pair still uses distinct vendors. A rejected
turn blocks consensus and finish.

This guarantee applies only to the [offline smoke runner](independent-dual-smoke.md).
It relies on the caller to report the actual selections at each check.
