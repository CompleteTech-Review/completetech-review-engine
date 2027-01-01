# Structured JSON Member Uniqueness

`parseStructuredOutput` in `@ctr/core` (`packages/core/src/provider.ts`) validates model text against a compiled declarative Zod schema. Before this change, `JSON.parse` silently kept the last value when a JSON object repeated a member name, so ambiguous payloads could pass schema validation depending on member order.

## Behavior

An internal iterative scanner in `packages/core/src/structured-json-member-uniqueness.ts` inspects the original structured JSON text before `JSON.parse` runs:

- **Duplicate detection:** Each object frame tracks its own `Set<string>` of decoded member names (decoded via `JSON.parse` on the raw string token). Repeated names within the same object — including escaped equivalents such as `"\u0064ecision"` and `"decision"`, escaped slashes/quotes, surrogate pairs, and repeated equal values — are rejected with `ProviderError({ kind: 'output_invalid', provider })`.
- **Sibling objects:** Separate objects (including objects inside arrays or sibling properties) have independent key sets, so identical member names across sibling objects remain valid.
- **String contents:** Escaped quotes, backslashes, and JSON punctuation inside string values are skipped as string content rather than treated as structural delimiters.
- **Unlisted keys:** Duplicate members are rejected even for keys not declared in the target schema.
- **Bounded depth:** The scanner is iterative and caps container nesting at `MAX_STRUCTURED_JSON_DEPTH` (64). Deeper inputs fail immediately with `output_invalid` without recursion or passing excessive nesting to `JSON.parse`.
- **Malformed JSON:** Syntax errors return `'malformed'` from the scanner so `JSON.parse` continues to handle them through the existing `output_invalid` path without echoing model text.
- **Schema compilation:** `compileStructuredSchema` still runs first, so invalid schema declarations continue to fail with `invalid_request`.

## Scope

This change is intentionally limited to `parseStructuredOutput`:

- No new dependencies are added.
- No automatic repair or retry is performed.
- No provider adapters are activated or modified.
- Plain-text and streaming responses are unchanged.
