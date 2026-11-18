---
'@ctr/evidence': minor
---

Add bounded JUnit XML and coverage (lcov, Cobertura XML) normalizers that map test
results and coverage onto a pull request's changed lines and reject malformed
reports with a typed `NormalizationError` reason.

Reject contradictory optional JUnit aggregate counters and unsupported result
placement so omitted or misplaced failure content cannot normalize as passing.
