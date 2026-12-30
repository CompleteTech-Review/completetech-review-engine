# Probe completion and exact-version fallback health

`createRuntimeProbeSchedule` binds the process-local scheduler to
`RegistryRuntime.probeWithCompletion`. A scheduled target remains active until both
the bounded `result` and tracked `completion` settle. The result may resolve or
reject before cleanup finishes; neither outcome permits the scheduler to start the
next target or cycle while completion is pending. `stop()` aborts the schedule,
waits for outstanding completion, and prevents another timer from starting work.

The offline fixture in
`packages/model-registry/test/probe-completion-fallback.test.ts` uses deferred
promises and fake timers to hold completion after both a resolved and rejected
result. It also sends exact model-version health observations to
`decideFallbackSubstitution`: health is converted to the existing `available`
eligibility input by matching both model ID and version, and independence is
supplied explicitly through reviewer provider fingerprints. The fixture checks
approved order, exact-version isolation, and the no-candidate result when all
approved candidates are ineligible.

The local health map is a test stand-in, not a registry readback or a claim about
production state. The decision function remains a pure point-in-time seam; callers
must supply trustworthy, fresh, tenant-bound health, approval, and independence
inputs and enforce the relevant policy at use. No provider was contacted, and
durable scheduling, production health readback, gateway integration, and deployment
remain outside this fixture.
