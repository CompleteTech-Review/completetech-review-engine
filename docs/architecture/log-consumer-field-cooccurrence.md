# Structured log consumer field co-occurrence

`compareLogConsumerFieldCooccurrence` compares explicit consumer field combinations
with caller-normalized event variant inventories from two structured log contract
versions. Each combination names an event and fields that must be guaranteed
together by at least one variant. A field counts as guaranteed only when it is
required and non-nullable; fields spread across mutually exclusive variants do
not satisfy a combination. The result identifies the consumer, its schema
version, event, missing field set, and whether the mismatch already existed.

Matching event names are compared across the supplied contract versions. Other
event names do not satisfy a requirement. Incomplete inventories produce an
`inconclusive` result because absence and co-occurrence cannot be established.
The module accepts only explicit requirements and normalized declarations: it
does not infer consumer needs, inspect real logs, execute tools, or connect to
runtime services. Its evidence ceiling is `static_tool`; inventory provenance
and completeness remain caller responsibilities.

Input bounds follow adjacent evidence comparators: 1,000 events, 10,000 total
fields, 10,000 variants, 1,000 consumers, 10,000 combinations, and 20,000
diagnostics. Output ordering is deterministic by consumer, event, then sorted
field combination.
