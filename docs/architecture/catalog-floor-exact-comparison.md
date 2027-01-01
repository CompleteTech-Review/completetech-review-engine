# Exact catalog floor comparisons

`reportCatalogFloorCoverage` compares each true positive count directly with the
caller-supplied precision and recall floor. It interprets the finite floor
number's shortest decimal representation exactly, including exponent notation,
and uses integer cross multiplication. A displayed ratio can therefore round
to a floor while the underlying count ratio remains below it; that measurement
is reported as `below_target`. Exact equality passes, and zero and one remain
inclusive boundaries. The numeric `precision` and `recall` fields remain
ordinary JavaScript ratios for display.

Counts and their denominators must be safe integers. Exact comparison applies
only to the supplied per-agent floor values and does not approve those values,
make production quality decisions, or enable a CI gate. Corpus and specialist
revision mismatches still produce `incomparable_revision` before floor status
is assigned. Synthetic full-catalog tests verify canonical ordering, summary
counts, one borderline agent, and mismatch handling; they do not establish
real agent quality.
