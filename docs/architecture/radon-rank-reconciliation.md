# Radon rank reconciliation

`reconcileRadonComplexityRanks` compares caller-decoded Radon complexity
observations with caller-supplied ranks and an explicit revisioned rank table.
Observations and rank claims join by exact file, qualified function or method
identity, and complete source location; input order and nested record order do
not affect the result. Each inclusive band maps a nonnegative complexity score
to a rank. A unique matching band that disagrees with the supplied rank is a
contradiction. Missing claims and uncovered scores are reported as absent ranks;
duplicate claims and overlapping bands are reported as ambiguous. Claims that
match no observation are reported separately as unmatched ranks.

Inputs are bounded to 100,000 observations, claims and bands, 512 characters per
text field, and complexity values through 1,000,000. Malformed and duplicate
observations are rejected. Band overlaps and gaps are preserved as meaningful
ambiguity and absence rather than treated as contradictions. Results are
ordered deterministically and carry `static_tool` evidence as a ceiling.

This internal offline helper does not parse source, execute Radon, authenticate
the report, validate the owner's rank policy, or establish inventory
completeness. The caller supplies the trusted revisioned bands and is responsible
for binding claims and observations to the same report. It creates no project
threshold and makes no claim that Radon ran freshly.
