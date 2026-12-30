# Locale namespace coverage

`compareLocaleNamespaces` compares caller-supplied i18next namespace inventories
by delegating each matched namespace pair to [`compareLocaleResources`](locale-resource-validation.md).
The module is internal to `@ctr/evidence`; it does not alter package exports,
sandboxes, manifests, or UI, and it performs no fallback inference, translation
loading, or I/O.

## Input model

The caller supplies:

- `namespaces`: explicit ordered list of unique namespace identities.
- `requiredKeysByNamespace`: plain object mapping each listed namespace to an
  array of required key paths (arrays of exact property names, keeping dotted
  literal keys distinct from nested paths).
- `sourceResources` and `targetResources`: separately indexed observation arrays
  containing `{ namespace, file, tree, complete }`. Each `file` label is preserved
  on summaries and diagnostics. Duplicate namespace records on either side throw.
- `sourceNamespacesComplete` and `targetNamespacesComplete`: booleans stating
  whether the corresponding namespace inventory is complete.
- `interpolation`: `{ prefix, suffix }` forwarded to `compareLocaleResources`.

Extra observed namespaces not listed in `namespaces` are validated structurally
and then ignored; they never satisfy a missing key or namespace.

## Diagnostics and ordering

- When the source observation for a namespace is absent, the result records
  `missing-source-namespace` if `sourceNamespacesComplete` is `true`, otherwise
  `unknown-source-namespace`.
- When the source observation is present and the target observation is absent,
  the result records `missing-namespace` if `targetNamespacesComplete` is `true`,
  otherwise `unknown-namespace`.
- When both observations exist, `compareLocaleResources` compares only that
  namespace's trees. Missing keys are never satisfied by identically spelled
  keys in another namespace. Each returned diagnostic preserves `namespace`,
  `sourceFile`, and `targetFile`.
- Output `namespaces` follow the caller's explicit `namespaces` order. Within
  each namespace, diagnostics follow `compareLocaleResources`'s deterministic
  ordering. Resource observation array order does not affect output.
- The returned object sets `evidenceLevel: 'static_tool'` and fixed
  `validatorVersion: '1.0.0'`, and never includes translation bodies. Treat
  namespace names, file labels, key paths, and variable names as potentially
  sensitive metadata.

## Bounds and non-goals

Inputs must be plain objects and dense arrays with no symbols or accessors.
Limits are exported as `LOCALE_NAMESPACE_COVERAGE_LIMITS`: 256 namespaces, 512
resource observations per side, 256 characters per namespace label, 1,024
characters per file label, and 20,000 diagnostics. Tree and path limits are
enforced by `compareLocaleResources`. Exceeding a limit or supplying malformed
input throws instead of reporting a gap, and caller inputs are never mutated.

This helper does not infer fallback namespaces, load translations from disk or
network, run i18next in a sandbox, authenticate inventories, or claim live
review or CI execution.
