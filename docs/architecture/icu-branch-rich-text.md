# ICU branch rich text placement

`compareIcuBranchRichText` compares tag occurrence counts within corresponding
selector branches in caller supplied, already decoded rich text observations. The
input uses the same bounded observation shape and validation limits as
`compareIcuRichTextParity`: parsed messages provide tag trees, and tag branches carry
exact selector keys. Tag IDs and selectors form each branch identity, including
nested selector paths. Sibling order does not affect matching.

Only branch identities present on both sides are compared. This leaves unmatched
locale specific plural categories out of the comparison and does not infer required
language categories. Within a common branch, tags in its contents and nested wrapper
children are counted by ID, preserving repeated occurrences. Diagnostics identify
the message, tag, selector path, and validated source coordinates. No translated text
is accepted or returned.

Missing observations follow source and target inventory completeness. Unavailable
and unsupported parse statuses remain distinct diagnostics. Malformed or excessive
input is rejected using the existing rich text limits. The helper does not parse ICU
or markup text, execute formatters, validate selector semantics, or establish runtime
translation quality. Its evidence ceiling is `static_tool`; it is an internal package
helper and does not imply that CI or runtime checks ran.
