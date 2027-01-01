# i18next key separator corpus v1

The Vitest corpus at `fixtures/evaluation/translation-key-separators-v1/corpus.json`
labels ambiguity at the lookup level. For each required `(locale, namespace, key)`,
the expected diagnostic contains every decoded source path in that same inventory
whose segments join with the configured `keySeparator` to exactly equal the required
key. A diagnostic is expected only when at least two distinct paths match. Repeated
required lookups are one lookup and produce one diagnostic.

Labels are compared as complete diagnostic objects, including the locale, namespace,
required key, and exact ordered source paths. The evaluator consumes each matching
label once, so duplicate actual findings cannot inflate the true positive count.
Precision and recall are scored across all labeled cases, and cases with no expected
diagnostics separately count false positives. Reversing resource inventory order must
leave the result unchanged.

The synthetic cases cover the default dot separator, a disabled separator, a custom
slash separator, repeated required lookups, visible collisions in an incomplete
inventory, and clean singleton paths. Identical collision paths in another locale
and namespace ensure findings remain scoped to the exact inventory. An array-valued
resource child is an invalid input per the detector contract and is checked to throw.

This measures the offline structural matcher only. A clean case with one visible path
cannot prove uniqueness when its inventory is incomplete. The detector does not run
i18next or model lookup precedence, namespace separators, plural/context suffixes,
fallback locales, or resource loading behavior. Precision and recall describe this
small synthetic corpus, not production translation catalogs.
