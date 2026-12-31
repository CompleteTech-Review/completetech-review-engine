# Comprehensive smoke evidence receipt

The offline `runComprehensiveSmoke` result includes `evidenceReceipt`, a
deterministic per-specialist explanation of the evidence gate. Entries follow the
same sorted specialist order used for graph construction and ledger records. Each
entry contains the specialist ID, the sorted and deduplicated required evidence
IDs pinned from the caller's applicable and mandatory inputs, the missing IDs, and
an outcome status.

`succeeded` means every required ID was present and measured cost stayed at or
below the pinned ceiling. `missing_evidence` reports IDs absent from a well-formed
result. `cost_exceeded` identifies valid measured usage above the ceiling and still
reports any missing IDs. `absent_result`, `malformed_result`, and `handler_failed`
distinguish an empty return, an invalid return shape, and a rejected handler.
Malformed and absent results report all required IDs as missing because no usable
evidence set was supplied. `timed_out` means the handler outlived its pinned
`timeoutMs` deadline; all required IDs are reported as missing. Legacy
evidence-array results remain supported; measured results use
`{ evidence, costMicrousd }`.

The handler is called once per specialist. The evidence and cost captured from that
single result drive both its receipt and its succeeded/failed ledger record, so the
finish gate cannot disagree with the explanation. Arbitrary additional handler
fields are not returned. The receipt is separate from the replay ledger, whose
schema and status records remain unchanged. Evidence requirements are not included
in the workflow document digest, so two runs can have the same graph digest and
different receipts when the caller pins different requirements.

This receipt explains only synthetic offline smoke behavior. It does not attest
evidence provenance, resolve specialist policy, or establish production corpus
acceptance. The smoke runner enforces each specialist's `timeoutMs` deadline as
described in [comprehensive-specialist-deadlines.md](comprehensive-specialist-deadlines.md).
