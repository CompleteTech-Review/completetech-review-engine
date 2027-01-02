# ARIA toggle state loss

`aria-toggle-state-loss` compares caller-normalized static observations across two snapshots. It reports a retained element only when it remains a `button`, its baseline has a defined `aria-pressed` state (`true`, `false`, or `mixed`), and a complete current attribute observation explicitly resolves the state to `undefined`.

Identity combines document ID, tree scope ID, and stable element ID. This lets an element move while keeping observations in separate documents or roots distinct. Changes among `true`, `false`, and `mixed` are counted as state transitions and do not produce loss findings. Dynamic values, unresolved roles, incomplete attribute inventories, and missing elements from incomplete snapshots remain inconclusive or unreported. A role change is counted separately.

The caller supplies the rule mapping and changed file line ranges. Findings include mapping status, WCAG metadata when the exact tool, version, and rule mapping is present, and changed-line attribution for the current location. Missing mappings produce an unmapped result with no WCAG criteria. The comparator performs no DOM extraction or publication and makes no WCAG conformance claim; it describes only the observed semantic change at the `static_tool` evidence level.
