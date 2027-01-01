# ARIA relationship target corpus v1

This synthetic corpus evaluates `inspectAriaRelationshipTargets` against literal
expected defects stored separately from the computed results in `corpus.json`.
The seeded revision has a missing label token and a duplicated description token
in one repeated component tree. A second tree retains matching IDs, demonstrating
that identical IDs resolve only in their own tree scope. The label attribute has
two tokens and only one is unresolved. Dynamic and partial document inventories
produce unknown results, which are retained as unscored cases. The corrected
revision adds the missing ID and removes the duplicate; two independent clean
changes cover separate copied content and layout content.

Replay from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-target-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test runs the inspector on every case in the versioned fixture, rejects
empty or repeated case IDs, matches definite defects by document, tree scope,
attribute, token and source location, and counts each expected match once. It
reports precision, recall and cases containing unknown results. A deliberately
wrong token label is also scored to prove that the scorer records both a false
positive and a miss.

These offline results describe only explicit normalized snapshots. They do not
establish extraction provenance, browser behavior, assistive technology behavior,
accessible names or WCAG conformance. Unknown results do not prove a target is
present or absent. This corpus does not establish an approved evaluation floor
and does not change the external evaluation gate; the owner must record any
quality target and gate decision.
