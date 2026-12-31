# FormatJS catalog ID reuse

`detectLocaleCatalogIdReuse` checks normalized FormatJS extraction units for IDs
whose default messages disagree inside the same explicit catalog scope. Each unit
provides a stable `catalogScope`, an `extractionComplete` flag, and messages with
`id`, exact `defaultMessage`, and source `location`. Scope identity is an input
assumption: units with the same label contribute to one catalog; different labels
are independent catalogs.

Defaults are compared as exact JavaScript strings. The detector does not trim,
case fold, normalize Unicode, or parse or flatten ICU placeholders. Identical
`(scope, ID, defaultMessage)` definitions are coalesced, and locations in a
conflict are distinct and sorted by file, line, and column. Conflict diagnostics
contain only the scope, ID, and source locations; message text is never returned.

A scope receives one `incomplete-extraction` diagnostic if any unit in it is
incomplete. Conflicts among the definitions that were observed are still
reported, while a clean result for an incomplete scope cannot establish that no
other conflicting definition was missed. This detector only checks source ID
reuse. Missing or incomplete source digests and duplicate-ID checks, along with
stale source revision analysis, remain in
`compareFormatJsTranslationKeyDrift`.

Inputs must be plain objects with dense arrays. Limits cap extraction units at
256, messages per unit at 5,000, total messages at 20,000, IDs, scopes, and file
paths at 1,024 characters, message text at 100,000 characters, aggregate counted
input text at 1,000,000 characters, and diagnostics at 20,000. Invalid input
throws `invalid input`; exceeding a bound throws `resource limit`. The helper is
internal to `@ctr/evidence` and is not re-exported from its package entry point.
