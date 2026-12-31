# Offline protobuf oneof split and merge

`diffProtobufOneofSplitMerge` compares caller-normalized protobuf message inventories by fully qualified message name and field number to report when retained field pairs gain or lose real `oneof` mutual exclusion. Results set `scope: 'message-structure-only'`: this describes message structure only and does not imply wire-compatibility verdicts, runtime validation, or sandbox execution.

## Supported subset

- Real explicit `oneof` groups are compared by their retained field-number membership, regardless of group naming.
- Pure group renames and movement or reordering of an intact group produce no split or merge changes.
- Removed and added field numbers are excluded from pair comparisons so removing a member does not report false splits among retained peers.
- Compiler-generated proto3 optional wrappers (`syntheticOptionalOneof: true`) are excluded as real mutual-exclusion groups; a proto3 optional field entering or leaving a real `oneof` with retained peers reports the resulting pair change.
- Two disjoint groups merging reports `gained-mutual-exclusion` for each newly paired cross-group retained pair; a member leaving several peers reports `lost-mutual-exclusion` for each separated pair.
- All outputs are deterministically ordered by full message name and ascending field-number pair, and all evidence is capped at `evidenceLevel: 'static_tool'`.

## Bounds and uncertainty

Validation is reused from `diffProtobufOneofMembership` (at most 1,000 messages and 10,000 fields per inventory, rejecting malformed shapes, duplicate field numbers, reserved ranges, and mixed synthetic groups with `invalid normalized input`). Before expanding pair results, the comparator sums candidate group-member pairs across both sides of all comparable messages and throws `compared pair limit exceeded` if the total exceeds `PROTOBUF_ONEOF_MAX_COMPARED_PAIRS` (10,000).

Incomplete or unknown inventories, incomplete messages, and unresolved fields emit deterministic diagnostics with `evidenceLevel: 'static_tool'`, return `status: 'inconclusive'`, and suppress pair comparisons for affected messages.

## Exclusions

This module is internal and offline. It does not parse `.proto` files, resolve imports, run compilers or sandboxes, modify policy, or perform live integration. Callers remain responsible for authenticating and binding inventories to the intended revisions.
