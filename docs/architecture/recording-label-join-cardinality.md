# Prometheus label join cardinality

`compareRecordingLabelJoinCardinality({ base, head })` compares two finite sets
of caller-normalized binary vector expressions. It is internal to
`@ctr/evidence`. The [vector matching label check](prometheus-vector-match-labels.md)
checks label presence. This comparison uses series values to find new
ambiguities in explicit `on(...)` matches.

## What a witness means

Suppose two left series differ by `instance` and share a `service`. A right
series has the same service and one of those instances. Changing
`on(service, instance)` to `on(service)` makes both left series candidates
for that right series. The outcome depends on the declared mode.

| Mode          | Side required to be unique for a matching key |
| ------------- | --------------------------------------------- |
| `one_to_one`  | Both, assessed independently                  |
| `group_left`  | Right                                         |
| `group_right` | Left                                          |

The caller supplies rules keyed by `(ruleset, group, kind, name)`, where
`kind` is `recording` or `alert`. Only matches with the same stable `id`
on the same rule in both snapshots participate. Moving source locations
has no effect. Added and removed rules or matches are ignored.

Each comparable operand supplies a complete `inventory.series` array.
Each row has an opaque `id` and a complete string-to-string `labels` map.
IDs must identify distinct series consistently within an operand across
snapshots. Repeated observations of one ID with identical labels count once,
regardless of label order. Conflicting maps for one ID are invalid. Distinct
IDs remain distinct even if all supplied values agree.

Each snapshot projects each row onto its own sorted `on` label list. The key
is a tuple of exact strings. Absent and empty labels compare equally and
`on()` produces one shared key. A group needs two distinct IDs on a required
side and at least one matching opposite ID. An unmatched group is silent.

A pair is new if those two IDs did not already form a matched conflict on
that side in base. A source move, a different opposite witness or a change of
key alone cannot make an existing conflicting pair new. A newly required
unique side, a first opposite match or a new member of an existing conflict
can introduce a new pair. Comparing group membership avoids enumerating all
pairs.

Each affected head group and side yields one diagnostic with the first
lexicographic new pair (`seriesIds`), the least matching `oppositeSeriesId`,
matching label names, operator, mode, rule and match identity, and head
rule, expression and operand locations. Label values and projected keys stay
internal. Results are ordered by rule identity, match ID, then side and pair.
Unassessed entries use base before head within each match. Each list retains
at most 1,000 entries and signals overflow independently with
`diagnosticsTruncated` or `unassessedTruncated`.

## Unsupported cases and evidence

- Supported operators are `+`, `-`, `*`, `/`, `%`, `^`, `atan2`, `==`, `!=`,
  `>`, `<`, `>=` and `<=` on two comparable vectors. Set operators (`and`,
  `or`, `unless`), unknown operators, implicit matching, `ignoring`, unsupported
  modes or modifiers, dynamic labels and incomplete or non-comparable operands
  leave the match unassessed. Use `unsupported` for other modes or modifiers.
- An unassessed snapshot prevents comparison of that match. The first reason
  per affected snapshot carries its source and operand side when applicable.
  Status is `partial` and other comparable matches still contribute.
  Otherwise the comparison returns `compared`.
- An `omitted`, `parse_failed` or `incomplete` whole inventory returns
  `incomplete` with the unavailable snapshots and no findings.
- Evidence is capped at `static_tool`. The caller owns normalization,
  completeness, stable identities, authorization, snapshot binding and safe
  identifiers and paths. This helper consumes inert decoded records. It
  cannot authenticate them. It performs no queries, PromQL parsing, rule
  execution or promtool invocation. It does not assess output label collisions,
  group include labels, sample types, temporal overlap or live cardinality.
  Synthetic tests establish only the offline comparison.

## Input bounds

Each snapshot allows 10,000 rules, 64 matches per rule, 10,000 observations
per operand and 100,000 observations overall. Series label names and values
together are limited to 8,388,608 UTF-16 code units per snapshot. Each label
map or `on` list allows 256 names matching `^[A-Za-z_][A-Za-z0-9_]{0,255}$`.
Values are limited to 2,048 code units. The vector matching check's safe
identifier limits apply to rule names, groups and rulesets (512 characters)
and match and series IDs (128). Operator strings are nonempty and at most
128 characters. Locations require repository-relative paths up to 1,024
characters and positive safe integer lines. Malformed records, duplicate rule
identities, repeated match IDs within a rule, repeated matching labels and
excessive inputs throw `invalid normalized input` without echoing data.
