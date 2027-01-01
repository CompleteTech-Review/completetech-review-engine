# Locale fallback coverage

`checkLocaleFallbackCoverage` checks required key paths against an explicit ordered
chain of already decoded locale resources. The first locale is the primary locale;
later entries are fallbacks in caller supplied priority order. It performs no loading,
language hierarchy inference, runtime i18next configuration, or I/O.

Each resource supplies a locale identifier, a bounded plain resource tree, and a
completeness flag. Required paths are arrays of exact property names, so a dotted
literal key remains distinct from a nested path. Repeated locale identifiers are
invalid. Duplicate required paths are deduplicated and results are sorted
deterministically. A primary hit is identified in the resolution. A missing primary
key is marked `fallback-only-key` only when every higher-priority resource has a
complete inventory and the first resource containing a string value is proven. An
incomplete higher-priority resource makes that resolution `unknown`; the checker
does not guess which later locale supplies it. `missing-key` requires all resources
to be complete.

When multiple fallback locales supply the same required string key, the first
supplier's simple interpolation signature is compared with later suppliers using
`compareLocaleResources`. Mismatched variables and escaping are reported by name.
Custom delimiters, formatting, nesting and malformed interpolation remain
unsupported under that helper's conservative rules. Outputs contain only locale
identifiers, paths, diagnostic codes and variable identifiers, never translation
bodies.

Tree, path and interpolation bounds follow `compareLocaleResources`: plain acyclic
trees, at most 20,000 nodes, 32 levels, one million characters per resource, 5,000
required paths and 20,000 diagnostics. The explicit chain is limited to 32 unique
locale identifiers. Invalid or over-limit input throws rather than producing a
coverage claim. This supported subset does not model i18next runtime settings,
language aliases, automatic hierarchy, namespace loading, plural resolution, or
network behavior. The caller remains responsible for establishing resource
provenance and inventory completeness.
