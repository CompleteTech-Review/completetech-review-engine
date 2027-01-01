# Open pull request sweep recovery after restart

`apps/worker/test/sweep-interrupted-page-restart.test.ts` composes
`createOpenPrSweep` with `createSweepRecoveryEnqueue` and one shared atomic admission
stand-in for sweep and webhook callers.

The first coordinator admits the first head from repository A, then its continuation
page fails. Repository B is still visited and its head is admitted. After the
coordinator is discarded, a webhook admits the head that was on the failed
continuation. A new coordinator sees a repartitioned inventory: the webhook head is
on page one, the earlier sweep head has moved to page two and advanced to a new SHA,
and repository B remains present. The restarted sweep reuses the webhook and
repository B admissions, admits the new SHA, and reports exact admitted, reused and
failed counts. The stand-in retains exactly one run for each processing key, including
separate entries for the old and advanced SHA.

This verifies restart behavior and shared-key convergence offline. It does not make
inventory authoritative, persist the stand-in, schedule sweeps, emit telemetry, or
enqueue real workflows; production durability and handoff remain open as described in
[sweep-recovery-admission.md](sweep-recovery-admission.md).
