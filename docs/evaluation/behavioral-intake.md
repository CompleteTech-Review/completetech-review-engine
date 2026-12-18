# Behavioral regression intake v1

This is a bounded, independently authored synthetic case inspired by a public
bug-fix/revert history. It is a starting point for TestPilot coverage, not a
representative M1 corpus or evidence of measured review quality.

- Source: [Flask #1996](https://github.com/pallets/flask/pull/1996), merged as
  `78a71a48dcb71cb930d747d9facef0dfa5a8f022`; [Flask #2006](https://github.com/pallets/flask/pull/2006),
  merged as `c4ec6954e57b1ab3cb5a0d178e6030f8bab6c149`, explicitly reverts it.
  The discussion describes a lazy-loading incompatibility and competing error
  propagation tradeoffs. The synthetic example isolates eager initialization;
  it does not reproduce Flask or assert that the revert resolved every tradeoff.
- Rights: the [license at the revert commit](https://github.com/pallets/flask/blob/c4ec6954e57b1ab3cb5a0d178e6030f8bab6c149/LICENSE)
  is a three-clause BSD license. The case contains no copied upstream code.
- Expected finding: `src/start.ts` line 2 eagerly invokes a deferred loader,
  potentially failing before startup. Severity `major` maps to `high` in the
  engine loader. The exact matcher is an evaluation label, not a claim that the
  current mock detector detects this case.

Load `fixtures/evaluation/behavioral-v1/manifest.json` using the existing
`loadEvaluationCorpus` entry point with its containing directory as root. The
case and snapshots are hash-pinned, synthetic, local, and offline. A missing
finding must count as a false negative; do not treat successful admission as a
successful review. Add further cases only after verifying public provenance,
license at the relevant revision, expected behavior, and independent labels.
Exclude security exploits, secrets, private data, and code with uncertain rights.
