# ResilienceGuard selected experiment attempts

`selectResilienceGuardCiAttemptEvidence` is an internal offline adapter for
caller-normalized Chaos Mesh and Litmus check retries. The caller independently
selects one attempt identity for each exact experiment/check pair. Each selected
attempt is bound to the supplied tenant, installation, repository and head before
its normalized result and trusted finding link are passed to
`assessResilienceGuardCi`. Experiment identity remains part of the pair, so two
experiments may use the same check ID without sharing a selection.

Only the selected observation can contribute. Earlier reproduced failures cannot
promote evidence after the selected attempt passed, was interrupted, or had another
non-promoting status. Identical duplicate observations collapse; conflicting copies,
missing selected observations and selected observations from stale scope make
discovery inconclusive through the existing CI evidence wording. Inputs and
collections are bounded, references remain opaque, and the existing assessor
preserves test `reproduced` versus runtime `verified` semantics and stronger prior
finding evidence.

Selection authority belongs to the caller. This adapter does not choose an attempt,
authenticate source records, verify that a check ran, execute experiments, ingest or
persist evidence, or authorize tenant/repository access. It is not exported from the
package entry point; production caller wiring and source authentication remain open.
