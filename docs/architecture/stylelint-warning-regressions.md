# Offline Stylelint warning regressions

`mapStylelintChangeEvidence` compares two caller-normalized Stylelint reports. Each
side must carry an executed Tier 0 Stylelint version and configuration hash; the
pins must match. The function never invokes Stylelint, reads configuration,
authenticates execution, or inspects screenshots.

The caller supplies file and line correspondence explicitly. A warning matches
only when its rule and mapped source position match, including columns and end
positions when present. Message text is not used. Duplicate observations are
counted: matching consumes one observation from each side, so reducing two
identical warnings to one leaves one removed warning when coverage is complete.

Added warnings retain their head path and position and are classified against
head-side changed lines as `changed_line`, `changed_file`, or `unchanged_file`.
Warnings without an explicit usable correspondence, files omitted from the
mapping, and incomplete inventories or reports leave coverage unknown. A parse
failure also leaves coverage unknown and never produces removal claims. Complete
inventories and reports with full correspondence are required before a missing
baseline warning is called removed.

Output contains only rule identifiers, source positions, classifications, and
static Tier 0 evidence. It makes no claim about visual behavior, rendering, or
tests. The caller remains responsible for binding both normalized inventories,
reports, pins, correspondence, and changed lines to the same review snapshot.
