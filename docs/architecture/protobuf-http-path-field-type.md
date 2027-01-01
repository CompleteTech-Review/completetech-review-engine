# Offline protobuf HTTP path field type

`diffProtobufHttpPathFieldType` checks explicit path variable field paths on HTTP
bindings that remain on the same protobuf RPC method and route. It resolves each
path from the after request message through normalized message descriptors and
reports the first missing field, repeated field, or field with an incompatible
kind. A terminal field must be singular and scalar; intermediate fields must be
singular messages.

Inputs are caller-normalized RPC bindings and message descriptors. Descriptor
inventories are bounded, and field paths are limited to 16 segments. Missing
descriptors produce an inconclusive `descriptor-unresolved` observation because
the type may be external. Removed routes and changed request types are skipped.
The detector does not parse raw HTTP templates or decode protobuf files, and all
evidence is capped at `static_tool`. Package exports, production wiring, and
policy defaults are unchanged.
