# Retry fallback budget

`@ctr/evidence` compares caller-normalized primary and fallback retry schedules
against one explicit operation deadline. The primary schedule uses
`assessRetryTimeEnvelopes`, including all declared attempts and caller-supplied
retry delay maxima. The check is applicable only when fallback is enabled and
its path is explicitly sequential; parallel alternatives and disabled fallback
are marked not applicable.

After a primary schedule that fits, the remaining budget is the operation
deadline minus its worst-case envelope. The minimum configured first fallback
attempt and handoff delay are returned as separate contributions and summed for
the fit check. A positive shortfall is a possible exhaustion condition, not an
observed incident. Missing bounds, timeouts, or explicit sequential-path data
remain unknown. Unsafe arithmetic also remains unknown. Results are bounded and
deterministic and carry a `static_tool` evidence ceiling; they do not execute
retry code, infer defaults, or establish runtime behavior.
