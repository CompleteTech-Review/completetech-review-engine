# ModelGuard dictionary array item comparison

`compareModelMapArrayItems` is a bounded offline comparison for array schemas stored as an object's schema-valued `additionalProperties`. It compares only dictionaries retained at the same object path. A dictionary's item path is represented by exact segments ending in `$additionalProperties` and `$item`, so literal property names remain distinct from structural path markers.

The supported object subset has inline `properties`, optional unique `required` names, and optional array-valued `additionalProperties`. Dictionary arrays use homogeneous `items` schemas with one primitive item type (`string`, `number`, `integer`, or `boolean`), optionally made nullable by a two-entry type union containing `null`. Supported item constraints are numeric bounds, string length bounds, `pattern`, `format`, `enum`, and `const`. Array length limits are validated but do not produce diagnostics.

The comparator reports primitive item type changes, newly nullable items, and supported constraints that are removed or relaxed. Added constraints and removed dictionaries are ignored. Declared sibling properties are not treated as dictionary values; nested dictionaries are compared independently. References, tuple items, complex unions, unsupported keywords, malformed retained dictionaries, and incompatible retained object/leaf shapes return one `inconclusive` diagnostic with no partial findings. Input traversal is bounded to 20,000 nodes, depth 12, width 1,000, and 512 UTF-16 units per string or key.

All diagnostics stay at `model_inferred`. The helper does not run a model, resolve references, validate runtime output, or establish full schema compatibility.
