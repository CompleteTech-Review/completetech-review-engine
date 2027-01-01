# i18next nested variable paths

`compareI18nextNestedVariablePaths` compares full static interpolation property
paths in explicitly required, corresponding string leaves of decoded source and
target i18next resources, and checks those paths against a caller-provided
static input shape. It is offline and deterministic. The result is attributed
as `static_tool`, and diagnostics contain paths and interpolation metadata
only; translated message bodies and interpolated content are never returned. The
helper does not execute i18next, change fallback policy, or run any formatter.

## Supported subset

Only the default `{{` and `}}` interpolation delimiters and `.` nesting
separator are supported. Each placeholder must contain one static dot-separated
property path, optionally followed by a comma and one named formatter, such as
`{{user.email, lowercase}}`. The unescape prefix is supported only immediately
before the variable path, as in `{{- user.html, raw}}`.

For each occurrence, the identity is `(escaping, variablePath, formatter)`.
Order and repeated identical tokens do not matter, while repeated leaf names
under different parent objects remain distinct. A changed property path is
reported with `missing-variable-path` and `added-variable-path` even when both
messages have the same occurrence count, root variable, and formatter name.

When `availableInputs` is supplied:

- If a key path matches a key containing a literal dot (alone or alongside a
  nested object path), the check reports `ambiguous-separator` and marks the
  result `inconclusive`.
- If a path is missing and `availableInputsComplete` is `true`, the check
  reports `unsupplied-variable-path` with `missingReason` set to
  `missing-root`, `missing-intermediate`, or `missing-property`.
- If a path is missing and `availableInputsComplete` is `false` or omitted, the
  check reports `unresolved-input` and marks the result `inconclusive`.

Custom delimiters, non-`.` nesting separators, dynamic keys, nested `$t(...)`
calls, leading/trailing/consecutive dots, formatter arguments, malformed braces,
and over-limit placeholder lists yield `unsupported-syntax` and an
`inconclusive` result. Missing resource keys follow `sourceComplete` and
`targetComplete`. Limits are exported as
`I18NEXT_NESTED_VARIABLE_PATHS_LIMITS` and match `i18next-formatter-parity`.

This helper does not execute translations, infer interpolation conventions,
validate formatter availability, load locale data, or claim runtime, browser, or
CI test evidence.
