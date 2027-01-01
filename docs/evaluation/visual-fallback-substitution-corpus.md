# VisualGuard fallback substitution corpus v1

This offline corpus exercises `compareTokenFallbackSelectionDrift` against
synthetic pairs of caller-normalized design token inventories and usages. Each
case has its own label, and the fixture records whether it is a seeded defect
or a clean control. It covers a reference swap after a source line moves, a
shared usage identity in multiple themes, reference-to-literal transitions,
unreachable candidate reordering, a stable reference winning at a new index,
primary restoration, chain exhaustion, and an uncertain candidate before a
later usable reference.

## Matching and score

The test invokes the production comparator in Vitest. An expected finding
matches an actual finding only when theme, usage ID, classification, base and
head statuses, and any exposed base and head references all match. Predictions
are consumed one at a time, so duplicate predictions cannot satisfy one label
more than once. Precision and recall are computed over all defect cases;
clean controls are scored separately by requiring zero findings. Literal
values are omitted from the comparator output and the test checks this with
distinct sentinel values on both sides.

The fixture deliberately includes a moved line while retaining the usage ID:
the comparator pairs by `(theme, id)`, not source coordinates. It also checks
that the same ID in separate themes stays isolated. Reordering unreachable
candidates or changing the winning reference's index is clean when the winning
reference itself stays the same. Restoration and exhaustion are labeled by
their own classifications, not counted as fallback substitutions.

## Limitations

These are synthetic normalized inputs, not findings from real pull requests.
The corpus does not establish a VisualGuard per-agent floor or owner-approved
quality target, and it does not exercise the complete multi-agent harness. The
comparator reports static selection evidence only: it does not execute CSS,
render styles, verify browser behavior, or establish visual equivalence. An
uncertain candidate encountered before a possible winner remains uncertain;
the comparator does not infer which later candidate would apply. Literal to
literal changes are intentionally unreported because literal contents are
omitted from the result. External design tools and visual snapshots are not
used.
