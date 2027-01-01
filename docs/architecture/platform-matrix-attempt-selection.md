# Platform matrix attempt selection

`selectPlatformMatrixAttempts` is an offline boundary for partial Playwright
matrix reruns. It accepts the expected installation, repository, and head scope;
the finding and expected projects; trusted test-to-finding associations; a list
of authorized attempts; and normalized result records. Each authorized attempt
and result carries `project`, `testId`, and `attemptId` in addition to the scope.
An attempt is selected only when all three identifiers match an authorized
tuple. Titles are display data and do not participate in matching.

The selector validates scope equality, rejects duplicate authorizations, ignores
results without an authorized tuple, and reports authorizations with no observed
result in `missingSelectedResults`. It passes only selected results and the
trusted associations to `assessPlatformMatrixCoverage`. Missing selected results
make coverage incomplete; a selected result with status `skipped` remains a
skipped test. Multiple records under the same authorized attempt remain together,
so the coverage assessor retains its repeated-result and conflict accounting
within that attempt. Records from earlier or otherwise unauthorized attempts
cannot create a cross-attempt conflict.

The coverage result remains responsible for project accounting, reference
attribution, evidence level, and card and summary wording. Build failures and
unverified results retain the assessor's existing exclusions. A retry that passes
can therefore be selected for one project while an independent failure in a
different project remains evidence for the finding.

This module does not authenticate an authorization or a result. The caller must
authorize the attempt IDs, bind them to the installation and repository, verify
CI provenance and current head freshness, establish snapshot completeness, and
provide genuine associations. Matching identifiers alone are not proof. The
helper is not wired to browser services, uploads, shared package exports, or live
CI; those integrations require their own authorization and trust checks.
