# Locale bidi placeholder coverage

`analyzeLocaleBidiPlaceholderCoverage` compares caller-decoded message segments in
two revisions of the same locale. Each interpolation occurrence has a caller
supplied stable ID. The helper expands choices into bounded paths, pairs occurrences
by message key, ID, and exact selector path, then compares the ordered isolate stack
at each occurrence. This catches a placeholder moved outside balanced isolates even
when the isolate markers still balance around literal text. Repeated IDs are allowed
on mutually exclusive branch paths, but duplicate IDs on one path are invalid.

Diagnostics contain message keys, occurrence IDs, branch selectors, source
coordinates, segment positions, and isolate kinds. They never contain translated
message bodies. Missing occurrences in complete inventories are reported as
unpaired; incomplete inventories and parser observations remain uncertain. Unmatched
PDI and unclosed isolates are reported on their source side. Unicode embedding
controls (U+202A–U+202E) are rejected as unsupported input.

The caller supplies parser output, source locations, stable occurrence identity, and
the completeness flags. Branches with different selectors are never guessed to be
equivalent. Limits mirror `locale-bidi-isolate-balance` for message size, nesting,
branch count, expanded paths, characters, and diagnostics. This remains
`static_tool` evidence: it neither requires every interpolation to be isolated nor
inspects interpolated values, invokes a formatter, or makes visual rendering claims.
The code is an internal module and is not registered as a tool or added to public
package exports. Rollback is removal of this module, its focused test, this note, and
its changeset; the existing isolate-balance check is independent.
