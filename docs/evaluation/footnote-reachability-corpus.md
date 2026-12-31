# DocSmith footnote reachability corpus

[footnote-reachability-corpus-v1](../../fixtures/evaluation/footnote-reachability-corpus-v1/corpus.json)
contains nine synthetic PRs for
[`compareMarkdownFootnoteCycles`](../architecture/markdown-footnote-cycles.md).
Each PR supplies normalized base and head inventories and hand-written expected
diagnostics. Run the replay from the repository root with

```bash
pnpm --filter @ctr/evidence exec vitest run test/footnote-reachability-corpus.test.ts --maxWorkers=1
```

## Cases

- `activate-unused-cycle` adds only the body reference on line 3. It reaches
  `a → b → c → a` through `guide`. The witness cites references on lines 21,
  31 and 41. The separate `aside` loop stays unreachable. `remove-one-edge`
  starts from that head and removes only `c → a` on line 41.
- `converging-bodies` adds a return edge from `chart` to `join`. Both routes
  now reach the cycle, so each body occurrence gets a finding.
  `shared-acyclic-suffix` adds the same routes without the return edge.
- `direct-self-loop` adds a reference from `key` to itself. `incomplete-base`
  and `incomplete-head` repeat that change with one inventory marked incomplete.
- `reused-labels` uses `plan` and `index` in three documents. Desk and field have
  cycles on different lines. Pocket has no return edge.
- `moved-existing-cycle` changes the entry point and line numbers while the
  same body occurrence retains access to the same directed cycle.

## Local results

The [test](../../packages/evidence/test/footnote-reachability-corpus.test.ts)
matches each label once within its PR by code, document path, body occurrence,
head line and directed cycle, allowing rotations of the witness. It checks
both labels and predictions against the local graph. Starting at the body, it
follows references to unique definitions in that document. Each witness step
must cite the line where the previous label's definition refers to the step's
target, including the edge from the last label back to the first. The same
cycle must have been unreachable from that body in base, ignoring line moves.

Four defect PRs and three clean PRs yielded **6 true positives, 0 false
positives and 0 false negatives**. Precision was **6/6 = 1.00** and recall was
**6/6 = 1.00**. Both incomplete PRs yielded no diagnostics (2/2 expected
abstentions) and were excluded from both denominators. In a separate negative
test, copying the desk witness into the field finding leaves one match, one
extra and one miss. Even a matching corrupted label cannot make those lines
valid in the field document.

These results cover only the synthetic inventories. The replay performs no
Markdown extraction, rendering, network checks or live agent evaluation. It
leaves the companion evaluation repository, release floors and gates unchanged.
