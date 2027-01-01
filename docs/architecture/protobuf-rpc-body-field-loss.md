# Offline protobuf RPC body field loss

`diffProtobufRpcBodyFieldLoss` joins caller-decoded `google.api.http` RPC
binding inventories (matching the shape of `diffProtobufRpcHttpBindingLoss`) to
caller-decoded protobuf message descriptor inventories (`ProtobufInventory`) to
find retained bindings whose unchanged explicit top-level `body` field no longer
resolves on the request message.

## Supported subset

- Retained services and methods are matched by exact fully qualified service
  name and method name, requiring an unchanged RPC `requestType` on both sides.
  Changes to `responseType` or streaming flags alone do not suppress checks on
  the request message.
- Bindings are matched across `primaryHttpBinding` and `additionalHttpBindings`
  by explicit HTTP verb and path template. Only retained bindings with an
  unchanged body selector are examined.
- Only explicit top-level field names matching `/^[A-Za-z_][A-Za-z0-9_]{0,127}$/`
  are resolved. Empty (`""`), wildcard (`"*"`), and nested dotted selectors are
  skipped without emitting diagnostics.
- A `lost-body-field` diagnostic is emitted only when the field resolved by name
  in the complete before-side request message descriptor and no longer resolves
  by name in the complete after-side request message descriptor. If the field
  number is still present under a different name, `renamedTo` and
  `afterFieldSource` record the rename because HTTP body selectors reference
  field names rather than tag numbers.
- Request message lookup uses the exact fully qualified `requestType`, so
  unrelated messages sharing a field name in another package do not mask a loss.

## Uncertainty and diagnostics

Removed bindings and changed body selectors remain the responsibility of
`diffProtobufRpcHttpBindingLoss` and are not reported here. Missing message
descriptors (`missing-message`), incomplete message descriptors
(`incomplete-message`), incomplete or unknown message inventories
(`message-inventory-incomplete`, `message-inventory-unknown`), incomplete or
unknown RPC/HTTP inventories (`inventory-incomplete`, `inventory-unknown`), and
incomplete services (`incomplete-service`) produce an `inconclusive` result.
When either message inventory is not `complete` or either referenced message
descriptor is missing or marked `incomplete`, `lost-body-field` claims are
suppressed.

Diagnostics include available binding, field, and message source references and
are deterministically ordered regardless of service, method, binding, or message
input order. Every diagnostic is capped at `static_tool` evidence.

## Bounds and non-goals

Inputs are validated through `diffProtobufRpcHttpBindingLoss` and
`diffProtobufFields`, inheriting their bounds on services, methods, bindings,
messages, fields, and source references, and rejecting duplicate service,
method, route, message, field-number, and field-name entries. Emitted
diagnostics are capped at 10,000.

This module does not decode descriptors, interpret response selectors, invoke
`protoc` or any external tool, or establish that any deployed route failed. It
remains internal and offline; package exports and runtime wiring are unchanged.
Callers remain responsible for authenticated extraction and binding each
inventory to its intended revision.
