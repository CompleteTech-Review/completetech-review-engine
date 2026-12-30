# i18next interpolation escaping observations

`compareLocaleInterpolationEscaping` compares bounded, caller-parsed observations for a
source and translated i18next resource. It performs no parsing, I/O, rendering, translation,
or language-default changes. Inputs are bound by locale, namespace, key, variable name,
escaping form, and source location. Reordered occurrences are equivalent; repeated uses
remain a multiset. Outputs use `static_tool` evidence and contain locations and variable
names, never translation contents.

The parser caller supplies each resource observation with `parsed`, `unavailable`, or
`unsupported` status. A parsed occurrence records `escaped` for ordinary `{{name}}` form
or `unescaped` for explicit `{{- name}}` form and its source location. The comparator
reports missing and added occurrences separately from changed escaping. A changed-escaping
diagnostic pairs source and target occurrences of the same variable deterministically.
Identical keys in different namespaces are independent. Missing keys are called missing
only when the corresponding inventory is marked complete; otherwise they are unknown.
Unavailable or unsupported parsing suppresses parity guesses for that key.

Global `escapeValue` settings are caller-supplied context. If either setting is unknown,
the result includes `global-setting-unknown`. The observation describes interpolation
syntax only: it does not interpret the setting as runtime rendering or decide whether
translated contents are markup.

Limits are exported as `LOCALE_INTERPOLATION_ESCAPING_LIMITS`: 5,000 resource observations
per inventory, 5,000 occurrences per observation, 50,000 nodes and 1,000,000 characters
per inventory, bounded namespace/key/locale/path/variable values, and 20,000 diagnostics.
Malformed or over-limit input throws. Inputs must be dense arrays and plain objects;
duplicate namespace/key observations, cycles, and shared object references are rejected.

This helper does not parse resource files or i18next syntax, validate interpolation
configuration, execute templates, infer runtime escaping, change language defaults, or
prove that a caller's parser observations are complete or correct.
