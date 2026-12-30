# Anthropic cache usage components

The Anthropic protocol boundary retains `cache_read_input_tokens` and
`cache_creation_input_tokens` on completed responses and streams as an internal
`cacheUsage` breakdown. Each component is optional: an omitted wire field remains
unknown, while an explicitly reported zero remains zero. Aggregate `ProviderUsage`
continues to include uncached input, cache creation, and cache reads, so public
responses and billing totals keep their existing shape.

Stream usage updates are cumulative. Reported component values are retained across
later partial updates, repeated values are accepted, and decreasing, malformed, or
overflowing counts are rejected. Offline protocol tests cover these cases with
synthetic responses and streams. They do not establish live provider conformance,
measure cache hit rates per run, define metrics, activate providers, add transport
calls or cache directives, or establish billing rates. Those outcomes remain
outside this internal accounting change under [ADR 0012](../adr/0012-provider-source-activation-boundary.md).
