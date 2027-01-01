# Agent card aggregate updates

The agent card keeps its visible findings, unresolved and severity values in the
definition lists. Its existing polite status region also reports aggregate
changes, with the agent name and stable ID when supplied. Initial values are
quiet; later updates name only changed totals, including transitions to or from
unavailable values. Severity categories are compared independently, so a changed
breakdown is reported even when its sum stays the same. Model step updates remain
owned by the separate timeline announcer.

The component compares values across renders of the same mounted card. Callers
rendering multiple cards with the same name should provide distinct IDs and stable
React keys. DOM rerender and axe tests cover silent initial and identical renders,
zero versus unavailable values, severity changes, count removal and restoration,
and repeated names. They do not establish behavior in every screen reader or full
WCAG conformance; integrated browser and assistive technology review remains open.
