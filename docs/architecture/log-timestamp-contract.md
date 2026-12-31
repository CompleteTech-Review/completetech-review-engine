# Log timestamp contracts

`compareLogTimestampContracts` compares two caller supplied, versioned inventories
of normalized event fields with an explicit consumer inventory. Timestamp encoding
is represented by a format plus its applicable epoch unit or zone. `epoch` requires
an explicit unit; `iso8601` requires an explicit zone. Those dimensions matter even
when the primitive field type stays `number` or `string`.

Each consumer requirement names an event and field and lists every encoding that
consumer accepts. The field is compatible when its complete encoding matches any
accepted encoding. Diagnostics carry both the consumer ID and schema version, so
separate versions of one consumer remain independently assessable. Missing events
and fields, incompatible encodings, and unresolved field metadata are distinguished.
The state marks whether the same requirement already failed in the earlier
inventory or became incompatible in the newer one.

If either inventory is incomplete, the result is inconclusive because absence
cannot prove a break. Consumer requirements must list at least one complete
encoding; malformed or excessive inputs fail with a generic `invalid input`
message. Results include names and versions only and never include raw log values.
This offline comparison does not infer timestamp formats from values, read logs,
connect to telemetry, or establish the provenance or completeness of caller data.
Its evidence ceiling is `static_tool`.
