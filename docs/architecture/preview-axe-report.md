# Offline preview axe report reader

`readPreviewAxeReport` reads bounded synthetic axe-core JSON bytes and projects
only rule and node outcomes. It accepts an admitted preview target and head
binding as separate caller inputs. A node becomes evidence only when a separate
mapping identifies its exact report group, rule and node index and maps it to the
admitted preview target. Conflicting mappings, missing mappings and another
target remain inconclusive. Violations become failed observations, passes become
passed observations, and incomplete and inapplicable nodes remain inconclusive.

The supported fixture subset is the four axe result arrays (`violations`,
`passes`, `incomplete`, `inapplicable`), each containing objects with an `id` and
`nodes` array. Each node must be an object; other axe fields are ignored. The
reader accepts at most 2,000,000 input bytes and 2,000 total rules and nodes.
Malformed, invalid UTF-8 and oversized input fail with a fixed error. Raw HTML,
selectors, URLs and explanation strings are never returned.

The caller must authenticate the report, admit the preview target, establish
head binding, and independently verify node mappings. `complete: false` preserves
an interrupted or partial run as incomplete. This reader does not execute a
browser, promote findings, upload reports or change existing trusted execution
and upload routes. Its normalized observations can be passed to the existing
AccessFirst CI evaluator, which retains the current evidence ceilings.
