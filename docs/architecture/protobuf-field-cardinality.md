# Offline protobuf field cardinality

`diffProtobufFieldCardinality` compares caller-normalized protobuf message inventories. A field is matched by `(fully qualified message name, field number)`, independently of its field name and declared type. The input supplies explicit `syntax` (`proto2` or `proto3`) and normalized `cardinality` (`singular`, `repeated`, `required`, or `optional`) for each descriptor. Proto2 required-to-optional changes are reported; proto3 `required` is rejected as invalid input.

The comparator reports a `changed-field-cardinality` diagnostic when a surviving, comparable field changes cardinality. Both source references are included when supplied. Message names and field numbers determine stable diagnostic order, regardless of inventory order. Duplicate message names and field numbers, malformed descriptors, invalid source references, sparse arrays, reserved or out-of-range field numbers, and inputs over the inventory limits fail with `invalid normalized input`.

Set `mapEntry`, `syntheticOptionalOneof`, or `ambiguous` on a descriptor to exclude it from ordinary field comparison. These flags are explicit caller-provided normalized facts; this module does not infer them from names or reconstruct descriptor semantics. Inputs that cannot be normalized must be represented by the caller as incomplete inventory/message data. No field addition or removal is inferred here.

All observations carry `evidenceLevel: 'static_tool'`. This offline contract consumes already-normalized inventories only. It does not parse `.proto` files, resolve imports, invoke `buf`, or claim complete wire compatibility. Authenticated extraction, pinned sandbox execution, and release policy remain owner responsibilities.
