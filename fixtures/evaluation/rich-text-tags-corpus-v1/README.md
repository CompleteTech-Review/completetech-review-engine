# Rich text tag corpus v1

This synthetic corpus replays versioned, already parsed source and target
observations through `compareIcuRichTextParity`. The fixture's `expected` arrays
are the independent labels: each entry is a complete diagnostic, including the
message ID, tag ID and path, and source coordinates when applicable. An empty
array labels a clean comparison.

Determinate diagnostics (`missing-tag` and `extra-tag`) are scored with exact
one-to-one precision and recall. `unknown-message` is kept in a separate
unavailable bucket because the target inventory is explicitly incomplete; it
does not count as a missing translation or a tag mismatch. The cases cover
matching translated observations, branch-local differences hidden by overall
tag names, repeated occurrences, nesting, identical tag names in separate
messages, and incomplete required-message coverage.

The observations contain parsed tag structures rather than raw markup. This
corpus does not parse markup, execute ICU messages, or define translation
policy. It evaluates only the documented static comparison output and source
location attribution.

Run the local Vitest replay from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/rich-text-tags-corpus.test.ts
```
