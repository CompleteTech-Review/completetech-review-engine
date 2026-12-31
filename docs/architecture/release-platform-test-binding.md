# ReleaseGuard platform-bound compatibility test evidence

`evaluateReleasePlatformTestBinding` adapts the normalized JUnit evidence
evaluator for matrix builds whose test names, classes and paths are identical
across operating systems or architectures. Each report carries a trusted,
independently verified `platform` identity and an `artifactId` supplied by the
trusted ingestion layer. Each finding carries the platform on which its test is
expected to run. Labels are bounded opaque identifiers; this function does not
authenticate them or discover a platform from JUnit content.

The adapter first validates every report's installation, repository, head and
normalized JUnit provenance using `evaluateReleaseGuardCi`, including reports
that no finding will use. It rejects an artifact ID associated with more than
one platform before matching. For each finding it then evaluates only reports
from the expected platform and maps any match back to the original input report
index and test case index. A passing or skipped test on the requested platform
cannot borrow a failure from a different platform. Duplicate matching cases on
the same platform remain ambiguous and do not promote evidence.

The underlying evidence ceilings and presentation wording remain in force:
only one matching failed case can raise `model_inferred` or `static_tool` to
`test_reproduced`; stronger levels are preserved; incomplete discovery cannot
promote; an empty complete snapshot says no evidence is available, while an
incomplete snapshot says availability is unknown. Platform selection does not
raise evidence to `runtime_verified`.

This is an offline adapter. The caller must authorize the snapshot, independently
verify platform identity and artifact ownership, bind reports to the current
head, and validate the finding-to-test association. It does not select retries,
upgrade versions, run builds, prove execution provenance, or wire results into
the user-facing card or summary.
