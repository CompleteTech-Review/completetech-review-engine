# ARIA rule mapping capture

`mapAriaRuleEvidence` snapshots the mapping version and each mapping row's
validated primitive fields and WCAG criteria before indexing it. The index owns
its finding type and criteria, so later caller activity while another row is
read cannot change which evidence is emitted. Duplicate tool, version and rule
keys and repeated criteria reject the full call; sparse arrays reject as
invalid input.

Each observation's rule and location coordinates are captured and validated
once. Diagnostics are constructed from those captured values, preserving input
order, duplicates, exact tool version matching and explicit unmapped results.
Locations and criteria in returned diagnostics are independent copies. Invalid
WCAG values and locations cannot be copied to output.

The mapper remains an offline normalizer for already executed static
observations. It does not change WCAG mappings, run tools, or change package
exports. Evidence remains bounded and labeled `static_tool` at Tier 0; callers
remain responsible for authenticating provenance and establishing mapping
authority and applicability.
