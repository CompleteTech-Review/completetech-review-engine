# Dashboard wireframes for review

Open [the static wireframes](dashboard-wireframes.html) locally in a browser. The
surface index follows the [dashboard inventory](../../planning/coverage.md#dashboard-surfaces-19):
foundation and accessibility are shared across the thirteen illustrated surfaces.
The source specification and figures are unavailable; the
[replacement contract](../spec/replacement-contract-v1.md) explains the gap.
These are proposed illustrations based on the committed inventory and task text,
not a reproduction of the original designs or an acceptance of runtime scenes.

Each surface has a populated fictional example and loading, empty, and error
examples. They are intentionally inert. The shared layout uses text labels for
status, readable contrast, semantic headings, a named navigation landmark,
visible link focus and a narrow-screen layout. A real implementation needs
keyboard operation, accessible announcements, graph and drag alternatives,
contrast verification and WCAG 2.2 AA testing; this document does not certify it.
Owner review and reconciliation with recovered sources remain open.

## Surface review map

The links below map the committed §19 inventory to the existing illustrations.
Each linked section contains a populated example and the three state examples.

| Inventory                    | Illustration                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------ |
| F01 Dashboard foundation     | Shared layout across the illustrations                                         |
| F02 Organization overview    | [Overview](dashboard-wireframes.html#overview)                                 |
| F03 Repository policy        | [Policy](dashboard-wireframes.html#policy)                                     |
| F04 Pull request review      | [Review](dashboard-wireframes.html#review)                                     |
| F05 Agent status cards       | [Agent cards](dashboard-wireframes.html#agents)                                |
| F06 Model comparison         | [Model comparison](dashboard-wireframes.html#models)                           |
| F07 Finding detail           | [Finding](dashboard-wireframes.html#finding)                                   |
| F08 Review quality           | [Quality](dashboard-wireframes.html#quality)                                   |
| F09 Workflow editor          | [Editor](dashboard-wireframes.html#editor)                                     |
| F10 Model and provider admin | [Providers](dashboard-wireframes.html#providers)                               |
| F11 Billing and usage        | [Billing](dashboard-wireframes.html#billing)                                   |
| F12 Audit and diagnostics    | [Audit](dashboard-wireframes.html#audit)                                       |
| F13 Planning session         | [Planning](dashboard-wireframes.html#planning)                                 |
| F14 Accessibility            | Shared considerations across the illustrations; conformance remains unverified |
| F15 Workflow builder         | [Builder](dashboard-wireframes.html#builder)                                   |

The product/design owner still needs to review the illustrations and visual
direction. The map documents coverage of the available inventory; it does not
establish approval or verify the unavailable original §19 sources.

## Source journal

- [Issue #631](https://github.com/CompleteTech-Review/completetech-review-engine/issues/631)
  asks for the mockups and their loading, empty, and error states.
- The [manifest](../../planning/manifest.yaml) records the dashboard task and
  related surface criteria; the [coverage inventory](../../planning/coverage.md#dashboard-surfaces-19)
  groups those surfaces.
- The [source register](../governance/03-register.md) records the missing
  original specification, figures, and Brand Standard v2. The replacement
  contract above records the bounded recovery search. Neither approves these
  illustrations as original product designs.

## Design token and contrast baseline

Issue #835 calls for colors, type and spacing from `ct-std-v1` and for light
and dark themes with sufficient contrast. The source register lists Brand
Standard v2 as unavailable; `ct-std-v1` is not present either. Their relationship
and values cannot be established from the issue or the checked-in assets. The
existing colors, system fonts and spacing are implementation choices, not
verified brand tokens. The design owner must provide the applicable standards,
clarify which version governs, and review the resulting token mapping.

Main already provides light and dark system-preference colors for the public
shell in `apps/web/app/globals.css`. The focused test
`apps/web/test/theme-contrast.test.ts` checks its ink, muted and accent text
against paper in both themes using the WCAG relative luminance formula and the
4.5:1 normal-text threshold. This proves only those six solid-color pairs, not
all rendered text, blended surfaces, controls or focus indicators. The test
parses root declarations in source order for the two system preferences. It
rejects imports, namespaces, CSS escapes in at-rule and property names, and
property registrations that can affect the tracked colors. Tracked declarations
must use supported selectors and conditions and cannot contain CSS escapes.
The selected colors must be six-digit hex values. It is not a browser cascade or
rendering test.
The tenant dashboard has a separate light-only palette in its CSS module; it
does not yet provide a dark theme. The existing styles do not establish either acceptance
criterion for the dashboard. Once the design owner supplies the standard,
engineering must implement and verify both dashboard themes against its actual
uses, including text and non-text contrast, and complete browser and manual
accessibility review. No owner approval or full WCAG conformance is implied by
the baseline test.
