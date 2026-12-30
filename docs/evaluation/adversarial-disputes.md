# Adversarial disputes synthetic corpus v1

`fixtures/evaluation/adversarial-disputes-v1/corpus.json` is a versioned local
corpus for the existing `runAdversarialWorkflowSmoke` runner. Each case keeps
synthetic primary, challenger and optional verifier responses in `responses`,
apart from the independently authored `expected` arbitration decision. The
corpus covers a low severity dispute, a high severity finding, a reproduced
blocker with absent verifier evidence, a same vendor verifier, sufficient
independent evidence for the existing veto, and a clean control.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/review exec vitest run test/adversarial-dispute-corpus.test.ts --maxWorkers=1
```

The test requires the complete unique case set, invokes the pinned five-node
graph for every case, checks ordered completion and separate agent attribution,
and compares each result to its expected decision. It also checks deterministic
outcomes when replay order is reversed, and confirms that wrong head and finding
bindings fail their respective workflow stages. Human referral remains the
expected result when severity/evidence is below the existing veto threshold,
verifier evidence is absent, or the verifier shares the producer vendor.

This is synthetic local workflow coverage. The corpus does not register or
enable a preset, establish live review quality, test provider performance, or
verify the provenance of injected responses. §14 parity, operational execution,
and preset availability remain unproven and require the documented engineering
and owner decisions.
