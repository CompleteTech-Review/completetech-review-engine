# Prometheus alert expression dependencies

`compareAlertExpressionDependencies` compares complete, caller-normalized rule
inventories. Each rule has a stable `evaluationScope`, independent of its group.
Recording declarations identify the output `series`; alert declarations carry
caller-resolved expression references classified as recording, external,
unresolved or ambiguous. This helper does not parse PromQL or resolve selectors.

A missing dependency is reported only when the same alert (scope, group and
name) remains in head, still references the series as a recording dependency,
and exactly one base recording rule produced that series in the same evaluation
scope while no head rule produces it. Producer group and rule name may change,
so a replacement in another group satisfies the dependency. Multiple base or
head producers, explicitly ambiguous references, external metrics and
unresolved selectors produce no missing-series claim. Removing the alert also
produces no dependency claim. Results retain sorted base alert and former
producer file and line locations.

Inputs are limited to 10,000 declarations and 100,000 total references, with at
most 1,000 references per alert. Identifiers, relative file paths, line
numbers and reference payloads are validated; duplicate declarations at the
same scope, group, kind, name and location are rejected. Output ordering is
stable regardless of inventory order. Omitted or failed extraction returns an
incomplete result with no claims.

The evidence ceiling is `static_tool`. Inventories and reference classifications
are caller supplied; this module does not establish their provenance or
completeness. It does not establish runtime availability, alert firing, outage
or evaluation timing.
