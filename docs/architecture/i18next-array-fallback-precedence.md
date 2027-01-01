# i18next array fallback precedence evidence

`checkI18nextArrayFallbackPrecedence` is an internal offline helper that traces which key is selected from a caller-declared ordered array of i18next fallback keys across two revisions (`base` and `head`). Each call site declares its `id`, optional `file` and `line`, explicit `locale` and `namespace`, ordered `keys`, and `emptyValuePolicy` (`skip-empty` or `accept-empty`). Keys are treated as opaque strings, so periods remain literal.

Each revision supplies catalogs keyed by `(locale, namespace)` with a `complete` flag and explicit per-key resolution outcomes: `present`, `empty`, `missing`, or `unknown`. No translation text values are accepted or emitted. Resolution scans the caller's `keys` array in order:

- `present` selects that key and 0-based position.
- `empty` selects that key under `accept-empty`, or skips to the next candidate under `skip-empty`.
- `missing` skips to the next candidate.
- `unknown` stops immediately and returns `inconclusive`, recording the unknown candidate key and position, because an earlier unknown candidate could mask later keys at runtime.
- An unlisted key is treated as `missing` only when the matching `(locale, namespace)` catalog has `complete: true`; otherwise (incomplete or absent catalog) it stops as `inconclusive`.
- Reaching the end of the array without selecting or hitting an unknown candidate returns `exhausted`.

For every call site `id` present in both `base` and `head`, the checker compares the resolved previous and current selections and emits deterministically sorted diagnostics:

- `earlier-key-masked-selection`: the effective key now resolves at an earlier position than before (for example, an earlier generic key became present or accepted).
- `later-fallback-forced`: the effective key now resolves at a later position than before.
- `selected-key-changed`: both sides select at the same position, but a different key (for example, after reordering the array).
- `fallback-exhausted`: previously resolved, now exhausted.
- `fallback-recovered`: previously exhausted, now resolved.
- `inconclusive-fallback`: either revision stopped at an unknown earlier candidate, incomplete catalog, or absent catalog; the overall result `status` is `inconclusive`.

Unchanged selections (including unchanged `exhausted` outcomes) emit no diagnostic. Duplicate call site IDs within a revision, duplicate `(locale, namespace)` catalogs within a revision, duplicate keys within a catalog, empty key arrays, sparse arrays, non-plain objects, invalid enums, and non-positive lines are rejected.

Inputs are bounded by `I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS` (`maxCallSites`, `maxKeysPerCallSite`, `maxCatalogs`, `maxEntriesPerCatalog`, `maxStringLength`, `maxTotalCharacters`, and `maxDiagnostics`). This helper does not load project configuration, execute application code, or run i18next; its evidence ceiling is `static_tool`. It does not establish runtime fallback chains across locales or namespaces, interpolation results, translation quality, or CI test execution.
