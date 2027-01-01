# ARIA labelledby embedded control value loss

`compareAriaLabelEmbeddedControl` compares caller-normalized `aria-labelledby`
owners and ordered target contributions across two snapshots. It reuses
`inspectAriaRelationshipTargets` for document and tree-scope resolution,
`indexChangedLines` and `matchChange` for attribution, and
`mapAriaRuleEvidence` for mapping and static evidence provenance.

Supported contributions are literal text, an embedded textbox value, and a
selected option value. Control values are supplied explicitly as strings (or
`null`) with a `static`, `dynamic`, or `unknown` source. The helper reports a
loss only when a retained reference uniquely resolves, the same embedded
control previously contributed a nonempty static string and now contributes an
empty value, and the ordered surrounding literal text remains identical and
nonempty. Numeric values must be normalized to their rendered text first, so
`"0"` is nonempty. A replacement string remains a contribution and does not
produce a finding.

Ambiguous ownership, unresolved references, dynamic documents or value
observations, and unavailable label contributions are inconclusive. Findings
are attributed only when the owner location matches a changed line and carry
the supplied ARIA rule mapping. The helper accepts normalized observations; it
does not parse markup, simulate a browser, compute accessible names, or make
claims about screen reader output. Callers remain responsible for the accuracy
and provenance of the snapshots and value sources.
