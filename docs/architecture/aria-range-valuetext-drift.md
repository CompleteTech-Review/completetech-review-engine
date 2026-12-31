# Static ARIA range value text drift

`detectAriaRangeValueTextDrift` is a bounded internal helper in `@ctr/evidence`.
The caller supplies before and after normalized snapshots of declared range
widgets and an explicit table mapping widget, role, locale, scale and numeric
value identities to labels. A finding requires the prior snapshot's text to
match its mapped label, the numeric value to change, and the new text to differ
from the uniquely mapped label for the new value. Labels may be shared by
different values. Numeric spellings that parse to the same finite number are
treated as equivalent.

Widget identity is the pair of document ID and widget ID; each snapshot may
contain that identity only once. Comparison requires equal role, locale and
scale identities. Missing optional value text is ignored. A missing label for
either value is counted as inconclusive. Invalid or duplicate label identities,
malformed values and inputs above 1,000 snapshots or labels are rejected.
Labels and value text are bounded to 4,096 characters, numeric strings to 128
characters, and identifiers and locales have fixed syntax and length limits.

The caller must normalize and authenticate both static snapshots, establish
that they represent the relevant before and after states, resolve widget roles,
provide the authoritative locale and scale identities and label table, and bind
the supplied execution provenance and versioned rule mapping to the checker.
The helper does not inspect a DOM, execute a checker, infer natural language,
compare locales, or expose page text. `static_tool` Tier 0 evidence is emitted
only for findings whose rule is present in the supplied provenance-bound map.

Results describe only the supplied static snapshots and explicit label table.
They do not prove a live control's behavior, completeness of the table,
accessible announcement, WCAG conformance, or behavior beyond the snapshots.
