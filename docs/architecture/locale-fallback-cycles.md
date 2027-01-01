# i18next locale fallback cycle analysis

`analyzeLocaleFallbackCycles` finds cycles in a bounded directed graph of locale fallback configuration resolved by its caller. Fallback configuration is independent of translation key nesting. The helper is internal to `@ctr/evidence`; it does not load translations, execute i18next, or change package exports.

## Input model

Each configuration names a locale, the source `location` (`file`, one based `line`, and one based `column`) and its outgoing fallback declaration:

- `complete` supplies destination locale names in declared order. Only destinations that have their own configuration are graph edges. Missing destinations produce diagnostics at the declaring configuration location.
- `terminal` explicitly declares no outgoing fallback.
- `unknown`, or an omitted outgoing declaration, means configuration is unavailable or unresolved. These cases produce `unknown-fallback-configuration`; they are not treated as terminal.

`requestedLocales` identifies the starting locales of interest. Duplicate requested names are collapsed. For every cyclic strongly connected component reachable from at least one requested locale, the result includes its sorted members, a closed deterministic witness, configuration locations for the witness edges, and all requested locales that can enter that component. Components unreachable from all requested locales are omitted. Witness selection uses the declared destination order, with deterministic component and diagnostic ordering.

## Bounds and evidence

Limits are exported as `LOCALE_FALLBACK_CYCLE_LIMITS`: up to 5,000 locale configurations, 20,000 fallback destinations, and 5,000 requested locales, with bounded labels and aggregate characters. Malformed input and exceeded limits throw. Results and configuration diagnostics carry `evidenceLevel: 'static_tool'` and preserve configuration locations.

The analysis reports graph structure only. It does not assert that i18next loops at runtime, derive locale policy, parse configuration files, or load translations. Callers must resolve fallback declarations and supply accurate locations.
