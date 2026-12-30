# Model output array item range comparison

`compareModelArrayItemBounds` compares two decoded ModelGuard object schemas offline. It examines retained properties whose values remain homogeneous arrays and reports when a numeric item's declared range becomes wider. Minimum and maximum endpoints are inclusive or exclusive, and removing a previous endpoint is reported as widening. Diagnostics use property path segments and append `$item` for item bounds, so a dotted property name remains distinct from nested properties.

Array length changes are reported separately as `widened-min-items` and `widened-max-items` at the array property path. These diagnostics describe changed declarations only; they do not generate model outputs or establish that any consumer failed.

The helper supports plain decoded objects, object properties, homogeneous primitive arrays, finite numeric bounds, and `minItems`/`maxItems`. Numeric item types must remain the same (`number` or `integer`) to compare item bounds. Unsupported keywords, tuple arrays, unresolved references, malformed or contradictory schemas, and ambiguous structural changes produce an inconclusive result. Input traversal is bounded by node, depth, width, and string length limits; exceeding a size limit throws `invalid or oversized input`.

Results are sorted deterministically and carry `model_inferred` evidence. This comparison does not validate a schema against a provider, execute a model, or prove runtime behavior.
