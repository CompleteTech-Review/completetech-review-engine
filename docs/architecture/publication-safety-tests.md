# Deterministic publication safety tests

Issue #399 traces this gate to CTR-REQ-028. It tests the existing runtime sanitizer,
consolidated composer and dry-run CLI; it does not certify a live GitHub writer or
replace the outstanding human security review.

`packages/review/test/publication-safety-fuzz.test.ts` is discovered by the ordinary
`@ctr/review` test command and therefore by CI. The test-only corpus in
`test/support/publication-fuzz.ts` includes 28 indexed fragments and 144 combinations
from fixed xorshift seeds `0x399`, `0x18a` and `0x20261113`. Failure labels include
the seed/case and output bound, so failures can be reproduced without unbounded
random runs. New minimal counterexamples should become explicit corpus fragments.

The gate checks five small output bounds, deep nesting and the 65,535-code-point
Unicode bound. It includes raw and malformed HTML, links, images, reference links,
entities, escaped syntax, fences, math, controls, Unicode and credential shapes.
The independent `commonmark` parser checks the rendered AST for active link,
image and raw-HTML nodes. Production uses `markdown-it`, so the oracle is not the
sanitizer's own parser. Separate rendered-text checks cover credentials, mentions/references
and the corpus's GFM bare-URL sentinel, because CommonMark does not implement GFM
autolink literals or mentions. Credential checks reject the complete synthetic secret
and token; a focused 13-character bound additionally rejects the `synt` prefix of
the existing password canary and a fabricated truncate-first result. These finite
checks do not establish that every partial credential or every truncation bound is
protected. Escaped literal HTML and protocol-relative text
are not confused with active nodes. This is a deterministic tested corpus, not a
proof about every possible Markdown dialect or every input string.

The composer tests reuse one actual mock-pipeline result instead of starting
hundreds of fingerprint workers. Each generated case varies the untrusted title,
body, path, repository, agent display and policy version. Summary-only, single-inline, and two-inline modes must preserve all finding occurrences in emitted rows/comments, the reviewed head,
and the required-work non-passing decision. Each emitted row binds its indexed title to its indexed path, including summary-only
rows. Each inline comment contains only the selected occurrence’s indexed title and
body markers. Fabricated swapped rows, mixed and swapped comment bodies, and swapped
comment paths are rejected. Markers are counted after independent parsing; an immutable deep snapshot checks that the
composer does not mutate its input. A separate clean-code review isolates missing
required work without an independent blocking finding. The single intentional current-PR
reference added by the trusted composer is distinguished from untrusted mentions.
The privacy oracle checks rendered review and inline comment bodies, and the check
output title and summary; check output text is asserted equal to the review body.
The structured inline `path` is deliberately kept equal to the input finding's file
path under the existing [publication contract](publication-sanitization.md#rules),
not sanitized as Markdown. The corpus associates each selected finding ID with its inline comment, checks its
indexed title and body markers and exact path even for adversarial path inputs. Consequently a path containing a credential or other sensitive
text can remain in the payload; this gate does not establish privacy of the entire
structured payload or prove that an external API will accept or protect that path.
That pre-existing exposure remains for the outstanding security review.

An oversized summary-only composition must throw `ReviewBodyTooLargeError`
without mutating its source result. The CLI test runs actual fixture parsing,
review execution, composition and artifact storage: safe output retains the
incomplete result, and an oversized attempt cannot create a payload, overwrite a
previous valid artifact or delete an unrelated file. These are local dry-run
artifacts; no GitHub write is attempted.

Run the focused gate with the repository-pinned toolchain:

```sh
pnpm --filter @ctr/review^... build
pnpm --filter @ctr/review exec vitest run test/publication-safety-fuzz.test.ts --maxWorkers=1
```

The development dependencies are declared on `@ctr/review`. A deliberate
sanitizer-bypass mutant (`return input`) was rejected by this gate; production
source was restored before validation. No length limit, decision rule or
production sanitization behavior was changed for this test work.
