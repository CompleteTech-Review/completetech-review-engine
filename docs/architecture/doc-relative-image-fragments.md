# Offline documentation SVG fragment comparison

`compareDocRelativeImageFragments` compares caller-extracted Markdown image uses
and caller-indexed SVG IDs across two revisions. Each use has a stable,
revision-local unique occurrence ID, source document path, source line, and
destination. Inline and reference-style Markdown images use the same normalized
input shape; extraction is the caller's responsibility. Retained occurrences
are matched by ID, and diagnostics use their current source locations.

Only local destinations with a nonempty fragment and a resolved `.svg` path are
assessed. Relative paths are resolved from each source document under the
repository root. Paths and IDs are case-sensitive. Path and fragment components
receive one percent-decoding pass. Remote URLs, plain image URLs, malformed
destinations, and SVG view specifications are left unassessed. A target absent
from a complete head index is `new` unless the base evidence already showed the
same missing target, in which case it is `pre-existing`. An incomplete base
index cannot establish whether a head failure is new.

The helper never reads or parses Markdown or SVG, executes dynamic markup, or
fetches assets. The caller is responsible for trusted repository-relative
resolution and for extracting complete static SVG ID indexes. An incomplete
index and a referenced duplicate ID are `inconclusive`; duplicate IDs do not
prove that a usable symbol target exists. Results are sorted by occurrence ID,
bounded to 1,000 uses/indexes/IDs and omit destination text. This is static
evidence about caller-provided data, not proof of browser rendering or runtime
SVG behavior.
