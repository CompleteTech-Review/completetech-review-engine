# Offline design token references

`validateDesignTokenReferences` checks caller-normalized, exact, case-sensitive token
keys against inventories scoped by theme. Each theme has a unique name, file label,
completeness flag and unique token keys. A token is either a terminal definition or
has one alias to another exact key in the same theme. Each usage identifies a theme,
changed file, positive line and key. The caller must extract and normalize these
inputs and determine completeness; no CSS, theme syntax, fallback, inheritance,
values or cross-theme aliases are inferred. A missing theme is unknown. In a
complete theme an absent direct or aliased key is missing; in an incomplete theme
it is unknown. Cycles in supplied aliases are reported even for incomplete themes.

Diagnostics include the theme and its file when known, changed-file location,
original key and failing reference. An alias cycle identifies the first repeated key
from that usage. Identical usages are deduplicated; distinct locations remain.
Diagnostics have deterministic ordering independent of input order. Names and paths
are potentially sensitive metadata; no token values are returned. The helper makes
no I/O or input mutations. It accepts at most 500 themes, 20,000 total tokens,
5,000 usages, 1,024 characters per label, one million total label characters and
one million resolution steps. Invalid, duplicate, ambiguous or oversized inputs
throw without producing partial results.

The existing VisualGuard model finding contract remains capped at `model_inferred`.
This validator returns diagnostics, not findings or provenance, and does not assign
an evidence level. A trusted runtime must authenticate and bind inputs, establish
completeness, execute and pin the validator, and correlate results before mapping
independent evidence to at most `static_tool`; report data cannot assert provenance.
The existing manifest lists baseline tools, but this helper does not establish that
Stylelint or any sandbox ran. The runtime and tool-pack owners must integrate and
verify those paths, or the manifest owner must decide on a model-only baseline.
No CI ingestion, rendering, screenshots, visual correctness or live review is
claimed. The existing model-only finding contract was already present.
