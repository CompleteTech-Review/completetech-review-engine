# OpenAPI retained media corpus v1

`fixtures/evaluation/openapi-media-retention-v1/corpus.json` contains three
synthetic pairs for the parameter content and response header media comparators.
The seeded pair has three operations: one changes a request parameter media
type, one changes a response header from content to schema, and one changes both
under the displayed header name `X-Format`. Its `/response` operation also keeps
the `201` response contract unchanged while changing the `200` contract. The
pair includes reserved `Accept`, `Authorization`, and `Content-Type` headers.
The clean pair changes header and media casing only. The malformed pair combines
parameter `schema` and `content`, so parameter comparison is inconclusive.

The Vitest replay calls both production comparators on every pair. Labels are
separate for parameter diagnostics and response header diagnostics and retain
the complete identity reported by each API: path, method, parameter name and
location, or response status and lowercase header name, plus the old and new
media identities where available. A prediction earns credit only when every
diagnostic field matches an unused label exactly. Thus duplicate predictions
cannot reuse a label, and a finding from one comparator cannot satisfy a label
for the other.

On definitive cases, the local run produced 2 true positives, 0 false
positives, and 0 false negatives for parameter content (precision 2/2 = 1.00;
recall 2/2 = 1.00), and the same scores for response header media. The clean
case produced 0 false positives across both comparators. The malformed case is
asserted inconclusive for parameter comparison and excluded from both scoring
denominators. Cross-direction checks deliberately score each comparator's
predictions against the other comparator's labels and get zero matches.

Run from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/openapi-media-retention-corpus.test.ts --maxWorkers=1
```

This is a small, synthetic evaluation of already-decoded OpenAPI objects. It
does not establish extraction completeness, resolve references, detect duplicate
JSON keys discarded by a parser, validate full OpenAPI semantics, or verify
runtime behavior. Results do not set or change an owner-approved evaluation
floor. Production code, companion repositories, and evaluation gates are
unchanged.
