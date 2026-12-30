# Offline protobuf message removals

`diffProtobufMessageRemovals` compares caller-normalized protobuf message
inventories and reports a message that was present before and is absent after.
Identity is the exact fully qualified message name, including nested names such
as `acme.v1.Order.LineItem`. Short names in separate packages remain distinct.
Each disappeared message produces one `removed-message` diagnostic, including
messages with no fields. Changes to fields on a message retained by exact name
are outside this helper's output.

Absence is reported only when the `after` inventory has `status: 'complete'`.
An incomplete or unknown head inventory produces its corresponding inventory
notice and no message removal claims. A non-complete `before` inventory also
makes the result inconclusive, while explicitly listed messages can still be
compared against a complete head inventory. Duplicate full names are invalid.
Output observations are sorted by full name after inventory notices.

Inputs use the message and field shapes, validation rules, source references,
and limits of the protobuf field inventory comparator: at most 1,000 messages
and 10,000 total fields per inventory. Names, fields, and optional `{ file,
line }` source references must pass those existing normalized-input rules.
Malformed input is rejected with the generic `invalid normalized input` error.

The helper is internal to `@ctr/evidence` and makes no file or tool calls. Its
`static_tool` evidence level is a ceiling for offline normalized data; it does
not prove that a parser or `buf` ran, and it makes no claim about wire
incompatibility. Callers must authenticate and bind inventories to revisions.
Import resolution, extraction completeness, `buf` execution, package exports,
manifests, and UI integration remain outside this helper.
