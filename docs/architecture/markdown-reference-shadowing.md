# Offline Markdown reference shadowing

`compareMarkdownReferenceShadowing` is a private, bounded evidence helper for
reference links whose destination changes after an earlier definition is added.
The caller supplies two parsed revisions with explicit document identities,
reference identities, definition identities, source locations and renderer
normalized labels. Each revision also supplies the renderer-confirmed winning
definition for every document and label. Definition `order` is a caller supplied
source-order value; array order is not significant.

A shadowing is reported only when the previous winner remains present with the
same identity, document, label, source path and destination; the current winner
has a new identity and earlier source order; and an unchanged reference identity
with that document and normalized label appears in both revisions. Changed,
removed or later duplicate definitions do not qualify. Results group each old
and new definition location with affected uses and are sorted by document,
normalized label and reference identity. Full, collapsed and shortcut reference
forms are represented by the caller as uses; this helper does not parse them.

Each revision may contain at most 1,000 combined uses and definitions, and at
most 1,000 winners. Identifiers are at most 256 characters; normalized labels
and destinations are at most 2,048 characters; source paths are at most 512
characters and must be repository-relative slash-separated paths. Locations
are positive safe integer lines, and definition order is a non-negative safe
integer unique within a document. Invalid input is rejected with one generic
error. If either revision is incomplete, the result is incomplete and includes
no shadowing claims.

The result is capped at `static_tool`. This is structural evidence from
caller-provided parsing and renderer winners; it does not authenticate those
inputs or establish external link availability. The helper performs no network
checks and remains internal to `@ctr/evidence`.
