# LocaleGuard visible changed-range corpus v1

`locale-visible-range-corpus-v1` is a fictional, offline evaluation of the existing
`detectHardcodedVisibleText` helper. Its independently authored observations and
expected labels cover a multiline visible string crossing adjacent changed ranges,
an accessible label, a localized fix, an unrelated edit in another file, an
identifier, whitespace, duplicate observations with different literal payloads,
and unknown visibility. A paired case repartitions the same contiguous changed
lines and requires identical attribution.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/locale-visible-range-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test matches file, full start and end span, diagnostic code, context, and
matched changed lines one to one. It reports confirmed diagnostics and unresolved
context observations separately. In this corpus, confirmed observations produce
4 true positives, 0 false positives, and 0 false negatives (precision 1.00,
recall 1.00). The unresolved set produces 1 true positive, 0 false positives,
and 0 false negatives (precision 1.00, recall 1.00). A deliberately wrong
diagnostic kind creates a false positive and a miss; repeated output cannot reuse
labels. The test also verifies that the distinctive literal marker is absent from
serialized detector output.

These results measure only the existing static helper on this small synthetic
corpus. Literal extraction, framework parsing, translation quality, broader
repositories, model behavior, and live reviews are not evaluated. No quality floor
or CI policy is proposed; external corpora and policy decisions remain open for
their owners.
