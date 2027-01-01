# Offline Markdown footnote broken-chain regressions

`compareMarkdownFootnoteBrokenChains` extends DocSmith's local footnote checks
to trace newly unresolved nested references back to the visible body references
that reach them. It reuses `MarkdownFootnoteCycleSnapshot` and
`resolveMarkdownReferences` so document-local normalization, path validation,
exact label matching, and explicit ownership match
`markdown-footnote-cycles.ts`.

## Behavior and determinism

- Body references have no `owner` and act as traversal roots.
- References inside a definition must supply an explicit `owner` with the
  definition's `documentPath` and normalized `label`. Ownership is never guessed
  from source layout.
- Each root runs a breadth-first search over uniquely resolved definitions,
  expanding each definition at most once per root. This avoids enumerating all
  paths through shared definitions or cycles and reports one deterministic
  shortest witness per `(rootOccurrenceId, endpointOccurrenceId)`.
- Outgoing edges are sorted deterministically by line, occurrence ID, document
  path, and label so tie-breaking is stable.
- Head findings are compared against base using stable
  `(rootOccurrenceId, endpointOccurrenceId)` identities so moved lines remain
  pre-existing.
- Unreachable definitions are never traversed. Identical labels in separate
  documents remain isolated.

## Explicit uncertainty

The result separates `diagnostics` from `uncertainties`:

- `incomplete-inventory`: when either snapshot has `complete: false`, no new
  broken-chain diagnostic is emitted because base cannot prove novelty.
- `ambiguous-owner`: a nested reference whose `owner` matches zero or multiple
  definitions is skipped and recorded explicitly.
- `ambiguous-root`: a body reference matching multiple definitions is recorded
  as uncertain rather than traversed.
- `traversal-limit`: traversal is bounded (default `1000` edge inspections per
  root, configurable via `maxTraversal` up to `10000`). If a base root hits the
  limit, diagnostics for that root are suppressed so pre-existing breakage is
  not misreported as new.

## Evidence scope

This helper emits `evidenceLevel: 'static_tool'` for offline analysis of
caller-supplied normalized inventories only. It does not parse or render
Markdown, execute tools in a sandbox, fetch external links, or claim that tests,
drills, or load tests ran.

The paired fixture at
`fixtures/evaluation/markdown-footnote-broken-chain-v1/corpus.json` covers
seeded, clean, and uncertain cases labeled independently by document path and
root occurrence ID. Local precision and recall are scored in
`packages/evidence/test/markdown-footnote-broken-chain.test.ts`; external
evaluation floors and replay harness gates remain open.
