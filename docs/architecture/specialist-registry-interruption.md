# Specialist stage interruption during real RegistryRuntime admission

The existing real-runtime test in `packages/model-registry/test/specialist-stage.test.ts` supplies immediate store and adapter responses, so it only covers the happy path and invalid outputs after admission succeeds.

`packages/model-registry/test/specialist-registry-interruption.test.ts` exercises `executeSpecialistStage` through the real `RegistryRuntime` with the synthetic `MockProviderAdapter` and a controlled `ModelRegistryStore` while admission is still in progress. No runtime policy, registry protocol, manifest rules, or provider activation logic are changed.

## Coverage

All cases use fake timers pinned to a deterministic base timestamp (`vi.useFakeTimers({ now: BASE_NOW })`), synthetic healthy selections for the `mock` provider with no credentials (`requiresCredential: false`), and deferred promises that deliberately ignore `AbortSignal` until explicitly released.

For each of the three asynchronous admission waits in `RegistryRuntime.invoke` (for the credential-free `mock` provider):

1. **Initial selection read** (`getSelection` call 1)
2. **Adapter creation** (`createAdapter`)
3. **Final selection re-admission read** (`getSelection` call 2, after `createAdapter` resolves)

the suite covers:

- **Parent cancellation during the wait**: aborts the parent `AbortController` before the deadline, verifies the wait signal is aborted and the stage settles to `{ status: 'cancelled', decision: 'incomplete' }` without a `findings` property, releases the deferred dependency with valid data, drains pending microtasks and timers, verifies no late `respond` invocation (or downstream admission step) occurs, and runs a subsequent valid stage on the same `RegistryRuntime` instance to confirm no cancellation leaked.
- **Stage deadline timeout during the wait**: advances fake timers to `timeoutMs - 1` (confirming the stage is still pending and the signal is active) and then to `timeoutMs`, verifies the wait signal is aborted and the stage settles to `{ status: 'timed_out', decision: 'incomplete' }` without a `findings` property, releases the deferred dependency with valid data, drains pending work, verifies no late invocation or downstream admission step occurs, and runs a subsequent valid stage on the same `RegistryRuntime` instance.

In addition, two separate cases test **re-admission revocation after adapter construction**:

- Return a selection with `model.enabled: false` or `connection.enabled: false` on the second `getSelection` read after `createAdapter` completes. Verify the stage returns `{ status: 'failed', decision: 'incomplete' }` with no `findings`, `MockProviderAdapter`'s `respond` callback is never called, and a subsequent valid stage on the same `RegistryRuntime` completes normally.

## Limits

- Only the credential-free `mock` provider path is exercised; credential resolution (`resolveCredential`) and managed provider activation/re-read waits are not covered here.
- Dependencies are offline synthetic doubles, so real database transactions, network socket aborts, and remote billing/quota stops are not exercised.
- As noted in [specialist-stage.md](specialist-stage.md), this coverage does not activate a worker, establish admission or quota authority, run live provider conformance, or complete #789.
