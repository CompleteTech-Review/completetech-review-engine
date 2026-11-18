---
'@ctr/evidence': minor
---

Add bounded JUnit XML and coverage (lcov, Cobertura XML) normalizers that map test
results and coverage onto a pull request's changed lines and reject malformed
reports with a typed `NormalizationError` reason.

Reject contradictory optional JUnit aggregate counters and unsupported result
placement so omitted or misplaced failure content cannot normalize as passing.

Validate the complete supported Cobertura tree, including ignored method line
records, and reject misplaced coverage content. Check optional root line totals
and class/package/root decimal line rates against unique class-level evidence,
with explicit duplicate-line accounting and bounded rounding semantics.

Track structural XML text across every decoded text and CDATA chunk independently
of the bounded diagnostic prefix, so whitespace padding cannot hide malformed
Cobertura content.
