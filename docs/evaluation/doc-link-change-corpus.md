# DocSmith internal documentation link change corpus

`doc-link-change-corpus-v1` is a fictional, offline corpus for the existing
`compareInternalDocLinkRegressions` helper. Its paired inventories cover a new
broken relative link, a pre-existing missing-file error moved to a new line, a
removed anchor, a corrected link, and unavailable anchor inventories. The
removed-anchor case contains two distinct occurrences pointing to the same file
with different fragments. Network checks are excluded.

The Vitest suite requires the exact five case IDs and compares independently
written expected observations one to one by case, status, diagnostic code,
occurrence ID, source path, and reported head line. The corpus produces 3
scorable observations: 3 true positives, 0 false positives, 0 false negatives,
precision 1.00 and recall 1.00. The 2 inconclusive anchor observations are
reported separately (one `unknown-anchors`, one `missing-anchor` after the base
anchor inventory was unavailable). A deliberately wrong label yields one extra
and one missed observation, so the check fails.

These results measure only this small synthetic static corpus. They do not
measure network availability, extraction completeness, live DocSmith execution,
trusted provenance, or production performance. The corpus sets no quality floor
or CI policy, and leaves companion evaluation data untouched.
