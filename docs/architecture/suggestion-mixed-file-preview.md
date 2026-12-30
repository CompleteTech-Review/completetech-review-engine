# Mixed-file suggestion preview fixture

The worker test `suggestion-mixed-file-preview.test.ts` submits one admitted capture
with four changed files. Each file has identical text and changed lines at the same
line numbers; the diff presents two separate hunks per file. The dry-run output has
one valid suggestion, one ordinary inline comment for stale expected text, one
summary-only finding whose range crosses the hunks, and one ordinary inline comment
whose candidate replacement would be changed by publication sanitization. A second
reader call that is revoked returns no payload.

The test parses the serialized suggestion block and applies it only to the original
text named by that comment's own path. It checks the resulting file text and the
reviewed commit ID, and verifies that comments for sibling files do not inherit the
valid candidate's suggestion. These synthetic fixtures exercise file/path association,
dry-run serialization, and the existing hunk and sanitizer gates.

This fixture does not prove that a Git blob belongs to the labeled commit, that a live
pull request still has that head, or that any GitHub write would succeed. It uses
plain text files and the existing diff and sanitizer behavior; it adds no language
support and makes no sandbox claim. Live writes and authoritative snapshot/head
verification remain outside this offline preview.
