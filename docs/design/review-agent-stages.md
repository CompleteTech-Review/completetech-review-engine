# Agent card and model timeline

`AgentStages` is a presentational component for a future live PR review view. It accepts
an agent name, one of the nine requested agent states, optional finding and
unresolved totals, optional severity counts, and an ordered list of model steps.
Each step needs a stable unique ID and model identity; context mode, finding count,
vote, elapsed milliseconds and cost in US dollars may be absent or null. Zero is
displayed as zero, while unavailable values are labeled as such. Partial severity
breakdowns show unavailable labels for missing categories. The supplied step order
is preserved and each vote stays with its model; this is not an agent decision or
a GitHub review event.

The status is readable text in an atomic polite status region, which a mounted
consumer can update when state changes. The timeline live region stays quiet on
initial mount and on unchanged rerenders or simple row reorders, and announces
newly available or changed context mode, findings, vote, elapsed time and cost
(including zero values). Each entry is compared by both its ID and its display
label so replacing a model under the same step ID clears the prior model's
announcement history and announces the replacement model's results. Withdrawn
results clear the live region so restoring the same value announces it again.
The caller must keep the component mounted for live announcements and provide
authorized, current data. An empty step list and missing severity breakdown have
explicit messages. Static markup tests do not prove screen-reader announcements
or full WCAG conformance; browser and assistive technology testing remains
necessary when the view is integrated.

`/dashboard-preview/review` mounts `AgentStages` with synthetic data; this
component does not connect to live reviews or provide rerun controls. The
existing wireframes are proposed illustrations, and the original specification and
figures are unavailable; design review and reconciliation remain open as described
in the [design index](README.md).
