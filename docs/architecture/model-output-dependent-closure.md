# ModelGuard dependentRequired closed-object closure

`compareModelOutputDependentClosure` compares decoded ModelGuard schema revisions offline. For each property retained at the same inline object path, it follows the after revision's explicit `dependentRequired` edges. When a reachable companion is not declared in that object and `additionalProperties: false` rejects it, the helper reports the impossible companion and one deterministic trigger-to-companion chain. A finding describes that conditional obligation; it does not claim the entire schema is unsatisfiable. The trigger can be optional: the obligation applies when it is present.

## Input assumptions

Supported nodes are inline objects with a `properties` record, optional unique `required` entries, optional `dependentRequired` arrays of unique property names, and optional boolean `additionalProperties`. Child schemas are objects or primitive `string`, `number`, `integer`, `boolean`, and `null` leaves. Dependency names may be undeclared property names, because that is the condition needed to identify a missing companion. Omitted or true `additionalProperties` allows undeclared companions; only false rejects them. Findings are limited to retained object paths and retained trigger properties.

Traversal is bounded to 20,000 input nodes, depth 12, width 1,000, and string length 512. Dependency cycles are visited once. When several paths reach the same missing companion for a trigger, the first code-unit sorted chain is retained. Refs, composition, malformed schemas and unsupported keywords yield one inconclusive result without partial findings. Comparisons remain `model_inferred`; there are no inference calls or runtime validation claims.

## Limits

The analysis treats the supported subset as ordinary JSON Schema `dependentRequired` behavior and does not resolve references or evaluate composition. It does not infer additional dependency edges, report unchanged impossibilities, or decide whether an optional trigger will occur. A missing companion means that if the trigger chain is activated, the closed object cannot include the required key.
