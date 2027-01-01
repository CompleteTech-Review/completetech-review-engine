# Offline Markdown fragment transclusion links

`validateDocFragmentTransclusion` checks normalized local links extracted from
shared Markdown fragments in explicitly supplied rendered host contexts. The
caller supplies the complete repository file inventory with final renderer
anchor IDs, the host document paths, each fragment's one-based source lines, and
each occurrence's stable site ID. A fragment link is resolved from the rendered
host path, because its local destination is interpreted relative to the page
that includes it. Repeated occurrences are checked independently.

The helper delegates destination classification, percent decoding, query and
fragment handling, relative path resolution, traversal checks, and path limits
to `validateInternalDocLinks`. Diagnostics retain the fragment path and line,
host path, inclusion site ID, and expanded link index. Missing anchors and
unknown anchor inventories remain separate diagnostics. `hostsComplete` records
whether the explicit host list covers every relevant host; incomplete coverage
is returned as incomplete result coverage and does not suppress checks for
supplied occurrences.

At most 1,000 host paths, inclusion sites, fragment definitions, total source
links, and expanded links are accepted. Expansion is counted and bounded before
any link checking. Paths are limited to 512 characters and normalized text to
2,048 characters. Invalid records, duplicate host or fragment paths, duplicate
site IDs, and oversized expansion fail with a generic error. Diagnostics do
not include raw destinations.

The caller is responsible for Markdown extraction, supplying the final rendered
host inventory and anchor IDs, identifying every inclusion site, and accurately
declaring host coverage. This helper does not invoke a renderer, inspect the
filesystem, discover inclusions, or request external links. Its
`static_tool` evidence level is an offline ceiling, not proof of runtime
rendering or complete extraction.
