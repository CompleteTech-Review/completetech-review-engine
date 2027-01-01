# Fault-hook recovery phase order

`assessFaultHookPhaseOrder` accepts caller-normalized sequence positions for
fault-hook events within a test attempt and expected operation. It orders events
by position, independent of array arrival. Positions must be non-negative safe
integers; tied positions do not establish precedence.

An evaluated recovery (`passed` or `failed`) is eligible for the existing
`resilience-fault-hook-results` projection only when the attempt has strict
position order across all four phases: supporting setup (`passed`), matching
triggered hook for the attempt, hook ID and expected operation, evaluated
recovery, and verified teardown (`setup < trigger < recovery < teardown`).
Either recovery outcome can demonstrate an evaluated check when this strict
order holds. When repeated matching triggers occur for the same hook and
operation, only the latest trigger strictly before the recovery is eligible;
earlier, tied, and later matching triggers are suppressed as `not-triggered` so
their refs cannot support the attempt. Shared setup and teardown events
(`hookId: null`) can support multiple hooks in the same attempt without being
mutated when another hook falls outside the ordered bounds. The normal
projection still requires one successful setup, the expected operation, one
evaluated recovery, and one verified teardown. Disabled hooks, another
operation, tied or reversed outer or inner phases, and failed teardown cannot
establish reproduction. Evidence refs and promoted levels come only from
qualifying attempts, with matching card and summary text. Incomplete snapshots
remain inconclusive. Stronger existing evidence is preserved, and the existing
explicit no-evidence wording remains in place.

The caller must authorize and normalize observations, their sequence positions,
repository, installation and reviewed head. This helper checks repository and
head binding through the existing projection and does not authenticate source
provenance. Sequence positions describe only the bounded local fixture supplied
for one attempt; they do not prove when remote or customer events occurred.
Experiment orchestration, network calls, external execution, and public API
integration remain outside this change.
