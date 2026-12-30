# Offline suggestion boundary

The dry-run review composer accepts explicit replacement candidates by finding occurrence
(`CTR-E10-F03-T02`, #396). A candidate is considered only for a resolved right-side
comment range. The diff resolver requires the repository, pull request and head labels to
match the review, validates blob hashes and diff lines, and requires the entire range to
lie in one hunk. The composer compares the expected whole lines with the content retained
by that validation, validates each candidate individually, and then screens the selected
inline suggestions per file as a set. Overlapping ranges (identical or partial) in the
same file are omitted conservatively, and non-overlapping edits for the same file are
applied together from bottom to top against the retained snapshot content and re-checked
with the existing syntax rules. If the combined prospective file fails syntax screening,
the conflicting suggestion markup is omitted while ordinary comments, noise ranking,
counts, and unrelated files remain intact. Unselected findings beyond the noise budget
do not interfere with selected suggestions. Optional candidate accessors (`suggestions`,
`get`, `expected`, and `replacement`) are read once per call or selected occurrence and
their captured values are reused. A rejected replacement leaves a valid ordinary comment
intact. This includes failures reading the optional suggestion map, its lookup method or
the candidate fields. An unprovable position stays in the summary.

The worker's `previewAdmittedSuggestions` adapter is an internal, opt-in path into that
composer. Its caller supplies review candidates and ranges plus the expected tenant, run,
repository, pull request and head identities; it cannot supply snapshot files, blobs or
diff text. The adapter obtains those fields only from `AdmittedCaptureReader`, checks the
capture and document against the complete binding and review identity, then reads the
admission again and requires an identical result before composing. An unavailable,
revoked or changed admission fails closed. The adapter performs no writes and does not
activate a worker path.

For JavaScript and TypeScript extensions, TypeScript's in-memory transpilation diagnostics
screen the prospective file for syntax errors. Strict `.json` files receive a `JSON.parse`
check on the prospective file. These checks are not type checking, execution, or proof of
correctness. Plain text is accepted without a syntax check; other extensions, including
`.jsonc`, are rejected. Screening deliberately rejects replacements that the publication
sanitizer would change, so some syntactically valid code is not eligible.

The snapshot is a caller-supplied assertion: a matching head label and Git blob hash do not
prove that the blob belongs to that commit. The current composer is a dry run and makes no
GitHub writes. A live integration must obtain the diff and content from an authoritative
snapshot of the reviewed commit, bind it to the repository and pull request, and check the
current head before writing under the publication contract. This offline validation alone
does not establish live applicability or complete #396's end-to-end acceptance.
