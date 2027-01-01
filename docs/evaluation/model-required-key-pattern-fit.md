# Model required-key pattern fit

`compareModelRequiredKeyPatternFit` is an internal offline comparator in
`@ctr/evidence` that detects newly impossible `required` JSON keys between two
decoded ModelGuard object schemas.

## Supported schema subset

- Object schemas with `type: 'object'` and optional `properties`,
  `patternProperties`, `additionalProperties` (boolean; omitted defaults to
  `true`), and `required`.
- Child schemas that are object schemas, primitive leaf schemas
  (`string`, `number`, `integer`, `boolean`, `null`), or boolean schemas
  (`true` / `false`).
- Bounded traversal limits: 20,000 nodes, depth 12, width 1,000, and string
  length 512. Cycles, non-plain objects, getters, non-finite numbers, and
  unsupported keywords return `inconclusive`.

## Safe pattern subset

Patterns are parsed with direct string scanning and never passed to `RegExp`:

- Anchored literal: `^<literal>$` (matches when `key === literal`).
- Anchored prefix: `^<literal>` (matches when `key.startsWith(literal)`).
- Escaped literal punctuation inside `<literal>`: `\\`, `\^`, `\$`, `\.`,
  `\*`, `\+`, `\?`, `\(`, `\)`, `\[`, `\]`, `\{`, `\}`, `\|`, `\/`, `\-`, `\:`.

Any other pattern (unanchored patterns, interior anchors, unescaped regex
metacharacters, character classes, quantifiers, alternation, or trailing
backslashes) is classified as `unknown`.

## Decision rules

For each required key on a retained object path:

1. An explicit `properties[key]: false` schema makes the key impossible
   (`explicit-false-property`).
2. A known matching `patternProperties` entry with schema `false` makes the key
   impossible (`explicit-false-pattern`).
3. An unknown `patternProperties` entry with schema `false` leaves the key
   `inconclusive`.
4. Otherwise, an explicit non-false `properties[key]` entry or an open object
   (`additionalProperties !== false`) leaves the key possible.
5. For a closed object (`additionalProperties === false`) with no explicit
   property entry, a known matching non-false pattern leaves the key possible;
   otherwise an unknown non-false pattern leaves it `inconclusive`; otherwise
   the key is impossible (`uncovered-required-key`).

Only newly impossible required keys are reported, sorted by path segments, key,
and reason. Unchanged conflicts are omitted. Diagnostics carry
`evidenceLevel: 'model_inferred'`.

## Limits

This helper is offline and internal. It does not execute arbitrary regular
expressions, sample model output, or alter runtime schema enforcement.
