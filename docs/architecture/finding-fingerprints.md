# Finding fingerprints

The original `buildFindingFingerprint` remains the line-based v1 API, including its byte encoding. The review gateways use v2: SHA-256 truncated to 128 bits over a fixed, JSON-encoded tagged tuple. A digest alone does not reveal its version. The gateway, review result, and dry-run artifact carry the algorithm and anchor codec; custom gateways that do not declare one produce `null` metadata.

The source adapter uses TypeScript 5.9.3 and the `ast-v1` codec. It anchors calls whose callee is the bare identifier `eval` (including optional calls) in named function, named arrow, class or top-level scopes, and a limited set of simple expression, return and variable nodes for generic rules. The codec preserves literal spelling, operators, optional access, array holes and AST statement boundaries. It does not hash enclosing bodies. Unsupported syntax, invalid or ambiguous locations, duplicate indistinguishable source anchors and parser failures reject the entire gateway response. A stable producer discriminator can distinguish otherwise identical anchors; locations and ordinals are never identity. Lines count LF characters only; columns are one-based UTF-16 units and exclude LF and CRLF terminators; node spans are half-open. Scope renames and syntax changes can change identity. This is not a universal semantic equivalence algorithm.

The heuristic parses JS, JSX, TS, TSX, and their CommonJS/ES module extensions, case-insensitively; other files are skipped for source findings. Syntax errors in parsed source reject the response even when no finding is emitted. Parenthesized callees are not detected. The heuristic now detects bare-identifier AST `eval` calls instead of regex matches in comments, strings, or property calls. It retains one finding per file and rejects repeated indistinguishable calls. The legacy `tests/missing` fixture shape maps to a singleton file identity. A file-level finding has no identity line; the existing publisher can still display it inline at line 1 through its fallback.

Input is bounded to 100 files, 1 MiB per file, 8 MiB total and 10,000 findings. Parsing runs in a worker with node/depth caps, a five-second deadline, a 128 MiB old-generation limit and at most four admitted workers. These are availability guardrails, not an OS sandbox. Node, depth and other resource caps, including parser call-stack exhaustion, report RESOURCE_LIMIT. Rejection can occur for valid inputs outside the supported subset or limits.

Existing persisted v1 values and suppressions are unchanged and are not silently aliased to v2. Switching producers changes hashes; rollback or mixed-version comparison does not automatically preserve suppression matching. Cross-commit lifecycle matching (#780) and persisted no-repost behavior (#397) are separate work.

Literal source text normalizes CRLF and lone CR to LF while preserving escape spelling. Previously generated v2 identities containing those literal line endings can change; supported LF identities remain unchanged. Body-less signatures do not create scopes. Constructors, private methods and identifier-named class-field arrows have named scopes; computed and anonymous members remain fail closed.

`planReviewWithPostedFingerprints` offers an opt-in offline preview using caller-asserted
posted fingerprints scoped to tenant, repository, pull request and exact fingerprint
algorithm and codec. At entry, the preview copies the result, diff context (including
suggestion maps), and history with `structuredClone`. Inputs must be cloneable parsed data;
uncopyable values are rejected. Scope and fingerprint validation use the copied data.
Previously
posted and repeated fingerprints are collapsed into the summary before the inline budget
is spent; only selected inline fingerprints are returned as `postedOnSuccess`. The returned
list is a proposed update, not proof of publication:
failures and ambiguous outcomes must not be treated as confirmed posts; block further
publication after an ambiguous outcome until it is reconciled. The caller must
provide complete trusted history and serialize publication and history updates. This
preview does not authenticate history, write to GitHub, persist receipts, reconcile
ambiguous outcomes, resolve GitHub threads, or coordinate concurrent publishers. The
existing default dry-run path remains stateless. Live never-repost behavior requires a
durable, scoped publication protocol and GitHub verification before activation.

`projectPostedFingerprintHistory` is an opt-in offline projection of a caller-supplied
complete batch of receipt observations. It accepts only confirmed inline posts; replayed
identical receipt IDs collapse, while conflicting duplicates, scope mismatches, ambiguous
outcomes and incomplete batches block projection. Summary entries, planned posts and
definitive failures add no fingerprints. The projection does not authenticate receipts or
prove completeness: its caller must authorize the source and guarantee that the batch
covers the full relevant publication history before passing the result to the planner.
