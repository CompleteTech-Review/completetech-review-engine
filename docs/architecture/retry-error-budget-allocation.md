# Retry error budget allocation

`assessRetryErrorBudgetAllocation` checks whether separately bounded retry
allowances for distinct error classes can collectively exceed a declared
operation attempt limit. It consumes caller-normalized records and neither
chooses retry values nor executes retries.

## Inputs and calculation

The caller supplies a positive safe integer `maxTotalAttempts`, including the
initial operation attempt, and a nonempty list of distinct error classes. Each
class has a `kind` (`retryable` or `terminal`) and a nonnegative safe integer
`maxRetries`. Terminal classes cannot have a positive retry allowance. The
caller must explicitly confirm independent cumulative counters and one shared
initial attempt, state `globalClampEnforced: false`, and provide
`resetSemantics: 'no-reset'`. Missing confirmation or unsupported reset
semantics makes the result inconclusive. A known global clamp also makes it
inconclusive because this check does not combine the error-specific limits in
the presence of that clamp.

When these conditions hold, the per-error retry bound is the sum of retry
allowances for retryable classes. The combined attempt bound is that sum plus
one shared initial attempt. The result is `within-budget` when the combined
bound is less than or equal to `maxTotalAttempts`, including an exact fit; it
is `exceeds-budget` when the combined bound is greater. The reported retry
bound excludes the initial attempt, while the combined bound includes it.
Arithmetic uses safe integers; if summation or adding the initial attempt could
exceed that range, the result is inconclusive with `unsafe-arithmetic`.

Malformed normalized shapes, identifiers, source coordinates, or per-error
retry counts throw a generic `invalid normalized input` error. Duplicate error
classes and retry allowances for terminal classes produce inconclusive results.
The input is not mutated, and sources are copied using only the documented
coordinate fields.

## Evidence and limits

Results carry `evidenceLevel: 'static_tool'` and the validator's version. This
is a calculation over caller-provided declarations, not proof that the caller
bound them to a reviewed snapshot or that a runtime follows those declarations.
The validator does not inspect policy files, establish reset behavior, enforce
limits, or execute retries. It does not change public exports. No test, drill,
load test, or live system result is claimed.
