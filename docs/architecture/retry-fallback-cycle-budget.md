# Retry fallback attempt ceilings

`assessRetryFallbackCycleBudget` answers how many attempts a single operation
can make when each visit exhausts its allowance with the same named error.
The [structural cycle check](retry-error-route-cycles.md) already identifies
cycles under particular counter and routing conditions. Here a shared
transition limit makes even a self-loop finite.

## Counting visits

Supply one normalized policy, a `startHandlerId`, an `errorClass`,
`maxTransitions` and an `attemptBudget`. Each route gives a unique
`(handlerId, errorClass)` pair, positive `attemptsPerVisit` and a
`nextHandlerId`. Use `null` for an explicit exit. Names match exactly,
including case. The caller must bind these facts to the same reviewed
revision and establish that every visit gets its full local allowance.

The starting visit costs no transitions. Every visit counts its initial
attempt and all allowed retries. Each fallback consumes one shared transition,
even when returning to the same handler. An exit ends the chain immediately
after counting that visit. With no transitions left, the final visit still
counts and its destination need not resolve.

The result compares `maxTotalAttempts` with `attemptBudget` only after
calculating the ceiling. Equality counts as `fits`. A larger total gives
`exceeds`. The reason distinguishes an explicit `terminal` exit from the
`transition-limit`. A missing start or reachable destination for the selected
error gives `unknown` with `missing-route` and the missing handler ID.
`transitionsUsed` includes a hop to an unresolved destination.

## Compact witness and limits

`witness.path` lists handlers in order of first visit. On a revisit,
`repeatFrom` gives the zero-based start of the repeating suffix. Otherwise
it is null. For example, with four transitions, a path of `[a, b]` and
`repeatFrom` of 0 represents `a → b → a → b → a`. With two attempts at
`a` and three at `b`, the ceiling is 12. The helper uses cumulative sums
to price full laps and the last partial lap. Work and witness size are
bounded by the route count regardless of the transition allowance.

Inputs allow at most 1,000 routes. Identifiers match
`[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}`. Counts must be safe integers.
The transition allowance and attempt budget can be zero. Negative counts,
zero attempts per visit, duplicate pairs and malformed records throw
`invalid normalized input`. Arithmetic uses BigInt internally. A total above
`Number.MAX_SAFE_INTEGER` gives `unknown` with `unsafe-arithmetic`.
Both unknown outcomes withhold the total.

This internal check produces versioned `static_tool` evidence only. It
does not extract policies, infer defaults, model changing errors or branching
routes, execute retries, or establish runtime behavior. Sandbox integration,
package exports, manifests and UI remain unchanged. No tests of a deployed
service, drills or load tests are implied.
