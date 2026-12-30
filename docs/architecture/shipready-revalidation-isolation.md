# ShipReady head revalidation isolation

`assessRequiredChecksWithHeadRevalidation` now allocates a fresh
`{ status: 'unknown', checks: [] }` object and `checks` array via `unknownAssessment()`
for every failed observation or reader error, instead of returning a shared module-level
object. Mutating a returned `unknown` assessment (for example, changing `status` or
pushing synthetic blockers into `checks`) cannot affect later assessments for the same
or another repository.

`isValidBinding` checks that its input is a non-null object before reading binding
fields or delegating to `assessRequiredChecks`. A `null`, `undefined`, or otherwise
invalid initial binding now fails closed with an independent `unknown` result before
`readBinding`, `readRules`, or `readChecks` is called.

The existing two-observation protocol is unchanged: `readBinding` runs before the
rules and checks readers start, and again after both readers settle. Offline tests in
`packages/review/test/shipready-revalidation-isolation.test.ts` use injected synthetic
readers to verify cross-repository mutation isolation, invalid and `null` initial
bindings, initial and final binding mismatches, rejected binding reads, stable bindings
with missing required checks, call counts, and observation ordering. They do not add
APIs, transport, or publication behavior, and they do not prove live GitHub API
authorization or behavior.
