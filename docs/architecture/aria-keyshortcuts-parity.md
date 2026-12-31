# Static ARIA shortcut parity evidence

`compareAriaKeyshortcutsParity` compares caller-normalized snapshots of stable
controls, `aria-keyshortcuts` declarations, and active explicit binding chords.
Control identity is scoped by the caller supplied document and control IDs.
The caller resolves bindings and supplies source locations; this module does not
parse JavaScript, inspect a browser, infer key aliases or make WCAG verdicts.

A finding requires the same normalized chord to be declared for the same
control in both complete snapshots and to have an established active binding in
the earlier snapshot. It is reported when that retained declaration has no
matching active binding in the later snapshot. Removed declarations and
declarations with no earlier established binding do not produce findings.
Repeated declarations and bindings are deduplicated by chord. The known
`Control`, `Alt`, `Shift`, and `Meta` modifiers are order-normalized; the final
key token is preserved as supplied, without platform alias assumptions.
Chords with unsupported modifier tokens are left unevaluated.

Incomplete snapshots produce an inconclusive result. Dynamic handlers or
incomplete binding inventories on either side suppress findings for that
control and count it as inconclusive when a retained, previously bound
declaration could be compared. Results are bounded to 1,000 controls and
observations per control and capped at Tier 0 `static_tool`. Complete status
means only that the supplied evidence was compared. The caller remains
responsible for stable identity, inventory completeness, binding resolution,
and accurate source locations.
