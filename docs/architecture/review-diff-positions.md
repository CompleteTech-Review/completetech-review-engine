# Snapshot-bound review comment positions

<!-- ctr-key: CTR-E10-F03-T01 -->
<!-- ctr-key: CTR-E10-F03-T03 -->

The supported dry-run publisher entry points, `composeConsolidatedReview` and
`renderDryRunPayload`, accept an optional `DiffPositionContext` alongside the
review result. The context's `snapshot` is a structural projection of the immutable
PR snapshot from the snapshot service (#340): repository owner/name, PR number,
reviewed head SHA, changed files (including content and blob IDs), and unified diff.
Callers pass the captured snapshot directly; they must not manufacture a diff from
finding coordinates or from the current working tree. The context is optional so
existing offline callers can still compose a review; without it all findings go to
the consolidated summary and check.

## Coordinate contract

The review's `commit_id` and check's `head_sha` remain the reviewed SHA. Inline
eligibility additionally requires exact snapshot repository/PR/SHA binding and an
identical finding SHA. The publisher emits the captured current filename as `path`;
renamed files use this path even for an old-side comment. Finding `line` is the last
line in the selected side's coordinates. By default the side is `RIGHT` (head).
`context.ranges` can explicitly select `LEFT` (base) and a `startLine` for a finding
occurrence using its zero-based `findingIndex`. Indexes distinguish duplicate IDs;
duplicate selectors are invalid. Multi-line comments emit `start_line` and
`start_side` only when the start precedes the end. Both endpoints and every line
between them must be on the same side in one hunk. GitHub assigns context endpoints
to `RIGHT`: an explicitly requested `LEFT` start or end must be a deletion row;
context endpoints on `LEFT` fall back to the summary without remapping coordinates.
A single-line comment omits the start fields. There is no fallback to line one,
nearby line, old filename or another file.

## Validation and summary fallback

The bounded parser maps context, insertion and deletion lines to each side's
absolute coordinates. It validates file/header identity, per-file addition/deletion
counts, hunk counts and order, nonoverlapping coordinates, safe integer bounds and
head-side text against the captured full file. Head content must match its Git blob
SHA. Every hunk, including a zero-count side, must fit the complete head and the
base length implied by head length minus additions plus deletions. Added/removed
files must cover the complete nonempty side and have a truly empty opposite side;
phantom prefixes and omitted tails invalidate the index. No-newline markers are
checked against the complete or implied side length. Missing files/lines, stale
bindings, wrong sides, reversed or cross-hunk ranges cannot consume the inline budget. Severity,
evidence/confidence thresholds and stable ranking still apply after position
validation. Each finding occurrence remains represented exactly once in the inline
or summary counts. The same composition boundary implements off-diff routing
(CTR-E10-F03-T03, #874): findings outside captured hunks or absent from the diff
appear under summary-only findings in the review body and check text, never on a
nearby or unrelated inline location.

Malformed or ambiguous snapshot evidence invalidates the whole position index, so
all findings remain in the summary. Unsupported Git quoted paths, control characters,
backslashes, binary patches, unavailable head content, and over-limit inputs also
fail closed. Plain paths containing spaces are accepted when all headers match
exactly. The resolver's conservative limits are 100 files, 2 MiB diff, 512 KiB per
head file and 4 MiB head content in total. Snapshot admission permits up to 300
changed files; captured snapshots above the resolver's limits remain summary-only.
No parser error produces a GitHub write.

The endpoint-side rule follows the [GitHub review-comment parameter contract](https://docs.github.com/en/rest/pulls/comments#create-a-review-comment-for-a-pull-request).
It is checked against public documentation and synthetic local runtime tests, with
no live API acceptance claim.

## Boundaries and limitations

This is position computation for the existing dry-run composer. Its tests execute
real local composition with synthetic snapshots; they do not establish GitHub API
acceptance or live publishing. Snapshot authority and tenant/run authorization are
upstream responsibilities: structural validation and content hashing are integrity
checks, not authentication. The parser consumes already captured evidence and does
not refetch a moving PR head. Removed-side text relies on the captured diff because
the snapshot does not contain full base blobs. A live publisher must independently
ensure that this reviewed SHA is still the intended publish target.

This task does not create GitHub suggestion blocks or validate replacement syntax,
apply replacements, or prove patch applicability. Those rules belong to
CTR-E10-F03-T02 (#396). No source schema or finding line-range schema is changed;
explicit range metadata is supplied to the publisher. The production worker's
separate publication activity is not introduced here.
