# ReleaseGuard protobuf membership companion corpus

`packages/evidence/test/protobuf-membership-corpus.test.ts` is a local synthetic
companion corpus for `diffProtobufOneofMembership` and `diffProtobufMapTypes`. It
uses paired caller-normalized inventories and labels each defect independently by
case, fully qualified message name, field number, and change kind. Cases cover a
retained field entering and leaving an explicit oneof, independent map key and
value type changes, the same field number in distinct messages, incomplete
inventory coverage followed by a corrected complete revision, and an unchanged
negative control.

The fixture assumes message names and field numbers identify retained fields,
oneof group names are irrelevant, and map entry names remain stable for component
comparison. The map type case changes one component at a time in its labels even
though both components change in the paired input. These are intentionally small
synthetic normalized records; they do not assert that a parser or descriptor
extractor produced them.

Predictions match labels one to one on the full label identity. An extra copy of
a prediction is a false positive, and a dropped label is a false negative.
Precision and recall use explicit denominators and are `null` when the relevant
denominator is zero. Inventory-incomplete and inventory-unknown diagnostics are
reported as unknown coverage separately and are excluded from defect precision
and recall. The incomplete case retains defects observed in the supplied records,
while its unknown coverage is still explicit; its corrected complete revision is
a separate labeled pair.

The suite does not generate protobuf code, select an acceptance threshold, invoke
ReleaseGuard or a model, bind inventories to repository revisions, or publish
external results. Integration owners still need authoritative extraction and
revision binding, corpus approval, harness execution, and an owner-set quality
floor and regression gate. No external evaluation result is claimed here.
