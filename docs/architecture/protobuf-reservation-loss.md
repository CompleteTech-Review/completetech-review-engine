# Offline protobuf reservation loss

`diffProtobufReservationLoss` compares caller-normalized inventories for two revisions. For each retained fully qualified message, it subtracts the head's explicit inclusive reservation intervals from the base intervals. The resulting ranges show where protection against future field-number reuse was removed. This describes loss of future protection; it does not claim a current wire incompatibility.

The helper also identifies head fields that reuse a base reservation, matching the existing number-reservations check. Those singleton numbers are excluded from protection-loss ranges so actual reuse is represented separately. Uncovered ranges retain the historical base reservation source when supplied. Adjacent uncovered ranges with the same source are coalesced. Message removal is outside this check, and same short names in different packages remain independent.

Intervals are processed as ranges, never by enumerating field numbers. Field numbers and inclusive interval endpoints must be between 1 and 536,870,911; field declarations in protobuf's implementation-reserved range are rejected. Duplicate messages or fields, malformed or overlapping/unsorted intervals, sparse arrays, and invalid source coordinates fail with `invalid normalized input`. Adjacent input intervals are valid. Inventories accept at most 1,000 messages, 10,000 fields, and 10,000 reservation intervals.

Incomplete inventory status or an explicitly incomplete retained message makes the result `inconclusive`, while findings supported by supplied data remain visible. Every result carries `evidenceLevel: 'static_tool'`. The internal helper consumes normalized data only: it does not parse `.proto` files, invoke `protoc` or `buf`, authenticate inventories, or bind them to revisions. Callers own those steps.

The module is internal to `@ctr/evidence`; it is not added to the package's shared exports, manifests, or UI.
