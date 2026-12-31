# Accessible interface review wire contracts

The model registry defines internal wire contracts for AccessFirst, VisualGuard,
JourneyWise, and LocaleGuard. Each contract carries the specialist's existing
rubric reference, appends its rubric instructions after the exact shared PR
context, and declares strict Zod fields for the specialist output. Generic finding
identity and stage fields are required on every row.

Wire rows are limited to 100 and are parsed as strict, complete domain findings.
AccessFirst retains its existing evidence and WCAG rules, including remediation;
the other three contracts validate their finding kind and recommendation together
with the shared finding fields. Free text decisions, extra properties, swapped
specialist kinds, and evidence levels above `model_inferred` are rejected.

This module is an internal contract adapter only. It does not register a stage,
activate a provider, alter policy, authenticate evidence, or establish that a
provider or live review used these contracts.
