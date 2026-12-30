# Offline protobuf reserved number reuse

`diffProtobufNumberReservations` compares caller-normalized inventories for two revisions. For each retained fully qualified message, it checks head field numbers against the base message's explicitly supplied reservation intervals. Intervals use inclusive integer `start` and `end` values; a singleton has equal endpoints. The helper never expands an interval and uses binary search over sorted intervals. Adjacent intervals are valid, while overlapping or unsorted intervals are rejected.

The result reports each reused number with the fully qualified message name and the supplied reservation and field source coordinates. Fields that do not reuse a base reservation produce no finding. Matching is scoped to retained messages, so equal numbers in different messages do not collide. This check does not infer implicit reservations or assess field cardinality, enum evolution, or release version selection.

Each inventory accepts at most 1,000 unique messages, 10,000 fields, and 10,000 reservation intervals. Message names are limited to 256 characters, source paths to 512 characters, and source lines must be positive safe integers. Field numbers and interval endpoints must be integers from 1 through 536,870,911; head fields in protobuf's implementation-reserved range are invalid. Duplicate fields, malformed or overlapping intervals, duplicate messages, sparse arrays, and invalid source coordinates fail with `invalid normalized input`. Inventory or retained-message incompleteness produces an `inconclusive` result with a notice, while findings supported by the supplied data remain visible.

Every notice and finding carries `evidenceLevel: 'static_tool'` as an offline evidence ceiling. This helper consumes caller-normalized data only: it does not parse `.proto` files, run `protoc` or `buf`, authenticate inventories, or prove that a tool ran. Callers remain responsible for authenticated extraction and binding both inventories to the intended revisions.

The module is internal to `@ctr/evidence`; it is not added to the package's shared exports, manifests, or UI.
