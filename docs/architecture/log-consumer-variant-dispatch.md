# Structured log consumer variant dispatch

`compareLogConsumerVariantDispatch` joins explicit consumer
discriminator-to-decoder mappings with caller-supplied event variant inventories
and discriminator bindings across two structured log contract versions. It
extends `LogConsumerVariantInventory` from
`log-consumer-field-cooccurrence.ts` with explicit `bindings` mapping each
`(event, variantId, discriminatorField, literal)` declaration to a variant.

For each event, discriminator field, and bound literal in `after`, the
comparator selects the matching explicit case decoder (matching both literal
type and value, with `-0` normalized to `0`) or the rule's `fallbackDecoderId`
when no case matches. It then checks whether the selected variant guarantees
every decoder `requiredFields` entry (required and non-nullable). Comparing per
event and literal catches two variants exchanging payload shapes even when the
union of fields and literals across the event stays unchanged. Extra required or
optional fields remain compatible.

Diagnostics never include raw discriminator literal values: literals are
identified only by `literalType` and a truncated SHA-256 `literalDigest`.
Ambiguous discriminator ownership (multiple distinct variants bound to the same
event, discriminator field, and typed literal) emits `ambiguous-discriminator`
and marks the result `inconclusive`. Incomplete producer inventories also return
`inconclusive`. The module leaves log ingestion and public package exports
untouched, performs no execution or I/O, and caps evidence at `static_tool`.

Input bounds follow neighboring evidence comparators: 1,000 events, 10,000
total fields, 10,000 variants, 20,000 bindings, 1,000 consumers, 10,000
decoders, 10,000 dispatch rules, 20,000 cases, 256-character string literals,
and 20,000 diagnostics. Output ordering is deterministic by consumer, event,
discriminator field, decoder, route, literal type, literal digest, and code.
