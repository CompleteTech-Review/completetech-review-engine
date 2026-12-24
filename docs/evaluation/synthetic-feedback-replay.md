# Synthetic feedback replay

The offline replay demonstrates expiry and measures the effect of a scoped rule on a fixed, labeled sample. It provides evidence for CTR-E09-F07, CTR-REQ-026 and CTR-REQ-050. [Issue #206](https://github.com/CompleteTech-Review/completetech-review-engine/issues/206)

With workspace dependencies installed, build once from the repository root and run either invocation:

```sh
pnpm exec turbo run build --filter=@ctr/evaluation... --concurrency=1
pnpm --filter @ctr/evaluation evaluate --feedback-replay
# Or run the built CLI directly.
node packages/evaluation/dist/cli.js --feedback-replay
```

Run the mode with the flag alone. The CLI reads the bundled fixture and writes a JSON report to standard output. The existing feedback scorer reads one positive and one negative synthetic signal and reports historical precision of 0.5. The audit record links the rejection to its finding and review run, identifies the sample rule by agent and fingerprint, and records when the rule activates and expires in UTC.

| Replay snapshot        | Rule state | Simulated precision | Simulated recall |
| ---------------------- | ---------- | ------------------- | ---------------- |
| 1 ms before activation | Pending    | 1/2                 | 1                |
| At activation          | Active     | 2/3                 | 1                |
| 1 ms before expiry     | Active     | 2/3                 | 1                |
| At expiry              | Expired    | 1/2                 | 1                |

Every snapshot lists each held-out finding's `findingId`, `agentId`, `fingerprint`, and `expectedFinding` label. To verify an exclusion, compare the finding's `agentId` and `fingerprint` with the audit record. The `simulatedExclusion` field contains the record ID only when both values match and the rule is active. Otherwise it is `null`.

The baseline scores all four findings. The simulated metrics omit excluded findings from the observed results and count any excluded expected finding as a false negative.

The metrics describe the bundled sample. Native child issues track command dismissal, feedback capture and learned suppression. [#389](https://github.com/CompleteTech-Review/completetech-review-engine/issues/389), [#782](https://github.com/CompleteTech-Review/completetech-review-engine/issues/782), [#783](https://github.com/CompleteTech-Review/completetech-review-engine/issues/783)
