# Protobuf RPC direction swap

`detectProtobufRpcDirectionSwaps` detects retained protobuf RPC methods whose
distinct request and response message types exchange places between two
caller-normalized revisions. It composes `diffProtobufRpcs` and
`diffProtobufFields`, matching services and methods by exact fully qualified
service name and method name so services or messages sharing a short name in
different packages remain distinct.

## Swap detection and field comparison

A swap is proven only when `diffProtobufRpcs` reports both
`changed-request-type` and `changed-response-type` for the same retained method
and `beforeRequestType === afterResponseType`, `afterRequestType ===
beforeResponseType`, and `beforeRequestType !== beforeResponseType`. Methods
whose request and response types are identical, or that only change streaming
flags, do not produce swap findings.

For each proven swap, the detector compares the before and after message
descriptors by field number independently in both `request` and `response`
directions using `diffProtobufFields`. Field numbers whose declared type differs
between the old and new message emit `changed-field-type` diagnostics carrying
the qualified method identity, direction, before/after message types, field
number, field names, declared types, and supplied method and field source
references.

## Uncertainty and evidence level

Each direction record distinguishes a verified comparison with zero conflicting
field numbers (`comparisonStatus: 'verified'`, `conflictingFieldNumbers: []`)
from an uncertain comparison (`comparisonStatus: 'inconclusive'`) caused by
missing referenced messages (`message-missing`), incomplete message descriptors
(`incomplete-message`), or incomplete/unknown message inventories
(`inventory-incomplete` / `inventory-unknown` with `inventoryKind: 'message'`).
Incomplete or unknown RPC inventories and incomplete services are preserved from
`diffProtobufRpcs` with `inventoryKind: 'rpc'`.

All findings are emitted at `static_tool` evidence level. Swap findings carry
`wireIncompatible: false` and make no claim of wire incompatibility from a
message-type name change alone.

## Corpus and open limits

`fixtures/evaluation/protobuf-rpc-direction-swap-v1/corpus.json` provides
seeded, clean, and uncertain replay cases with independent labels by qualified
RPC and direction. The test suite scores local precision and recall on the
non-uncertain replays and tracks uncertain replays separately. External
owner-recorded precision/recall floors and live replay harness integration
remain open (`externalFloors.status: "open"`).
