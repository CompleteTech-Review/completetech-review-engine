# Fault-hook recovery phase order

`assessFaultHookPhaseOrder` accepts caller-normalized sequence positions for
fault-hook events within a test attempt and expected operation. It orders events
by position, independent of array arrival. Positions must be non-negative safe
integers; tied positions do not establish precedence.

An asserted failed recovery is eligible for the existing
`resilience-fault-hook-results` projection only when a matching triggered hook
for the attempt, hook ID and expected operation has a lower position and no
matching teardown lies between trigger and recovery. The normal projection still
requires one successful setup, the expected operation, one evaluated recovery,
and one verified teardown. Disabled hooks, another operation, an early or tied
recovery, and failed teardown cannot establish reproduction. Incomplete
snapshots remain inconclusive. Stronger existing evidence is preserved, and the
existing explicit no-evidence wording remains in place.

The caller must authorize and normalize observations, their sequence positions,
repository, installation and reviewed head. This helper checks repository and
head binding through the existing projection and does not authenticate source
provenance. Sequence positions describe only the bounded local fixture supplied
for one attempt; they do not prove when remote or customer events occurred.
Experiment orchestration, network calls, external execution, and public API
integration remain outside this change.
