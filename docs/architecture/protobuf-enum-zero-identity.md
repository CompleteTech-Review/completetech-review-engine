# Protobuf first zero-valued enum identity

`diffProtobufEnumZeroIdentity` compares caller-normalized proto3 enum declarations between two revisions. It matches enums by fully qualified name and preserves each declaration's source order. When the first declared value numbered zero changes its name, the comparator reports both names and their supplied source coordinates. Later zero aliases and changes to nonzero values do not affect this identity check.

Duplicate numeric values are accepted only when the declaration explicitly reports `allowAlias: true`; duplicate value names and duplicate qualified enum declarations are invalid normalized input. Both inventories must be complete, and both matched declarations must be complete with source order available, before the comparator reaches a conclusion. Missing or unavailable order produces an inconclusive result. Unrelated enum names are ignored.

Some generated code and serializers expose enum values by name, so changing the first zero-valued name may affect name-based serialization or default-value naming. The finding does not establish a protobuf wire incompatibility: enum numbers and wire encoding are outside the claim. Every finding and notice is labeled `static_tool` as an offline evidence ceiling.

This helper consumes caller-normalized data only. It does not parse `.proto` files, run `protoc` or `buf`, authenticate inventories, or prove that extraction ran. Callers must bind both inventories to the intended revisions. It makes no release decision and is internal to `@ctr/evidence`.
