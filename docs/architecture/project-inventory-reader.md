# Project inventory reader

`readProjectInventory` adapts an injected source into the complete snapshot used
by `planProjectAdditions`. The source supplies the Project identity and cursor
pages for fields, each field's options, and views. Every page carries the Project
ID, so a response for another Project fails the read. The reader follows every
nested option page and returns `complete: true` only after all page streams end.

Pagination is bounded both by pages per stream and by 500 observed nodes in each
stream. A missing or repeated continuation cursor, malformed page, cancellation,
or page bound exhaustion rejects the whole read; no partial inventory is
returned. The reader preserves observed names, types, IDs, and view settings.
`planProjectAdditions` then validates duplicate names and identities across the
assembled inventory before it proposes operations, retaining existing option
IDs so an observed option is never proposed for recreation.

The source is injected and this module performs no GitHub transport, permission
checks, or writes. The caller must still ensure authorization and use the fresh
snapshot for its intended Project. The reader is deliberately not exported from
the package entry point while the surrounding write workflow remains out of
scope.
