# Offline Markdown directory index links

`validateMarkdownDirectoryIndexLinks` composes the internal documentation link
check with a caller supplied map of published directory routes to tracked
Markdown index files. A route is repository relative and can be written with or
without its final slash. Link destinations resolve relative to their source;
queries are retained for the existing link checker and fragments are checked
against the mapped index file's exact caller supplied anchor inventory.

The input contains `base` and `head` snapshots. Each snapshot supplies tracked
files, routes and extracted links. A link's caller assigned `occurrenceId`
identifies the same retained link across snapshots. Index moves are represented
by changing the route's `indexPath`. When a retained link resolved in base but
has a missing route, index file or fragment in head, the head diagnostic reports
the specific failure at the link's source path and line. A moved index that
preserves the anchor remains valid. Ambiguous routes (including slash variants
of the same route), duplicate files or link IDs, and untracked index paths are
rejected as malformed input.

Each snapshot is limited to 1,000 files, routes, links, and aggregate anchors.
Paths are limited to 512 characters; destinations and anchor strings are limited
to 2,048 characters. Results are sorted by occurrence ID. The adapter delegates
destination validation to `validateInternalDocLinks`, including external URL
ignoring, relative path rules, percent decoding, queries and fragment checks.
It performs no Markdown parsing, filesystem access, network requests or hosting
default inference. The caller supplies complete route and anchor inventories
and establishes extraction completeness, authorization and provenance.
`static_tool` is an offline evidence ceiling, not proof that extraction or a
tool ran.
