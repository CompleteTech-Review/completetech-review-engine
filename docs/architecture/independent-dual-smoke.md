# Independent dual synthetic smoke

The [fixture](../examples/workflow-independent-dual-v1.json) uses a trigger and
fan-out, fresh deep and verifier model turns, an all-votes consensus and finish.
The identities and work limits in the document are illustrative placeholders,
not registered models or production budgets. The existing workflow schema already
validates DAG structure and fresh-context configuration; existing independence
validation already rejects canonical model aliases and same-vendor selections when
an explicit vendor pair is supplied. Existing graph replay and consensus operations
provide order-independent classification and vote evaluation.

The package-local `runIndependentDualSmoke` validates the fixture and its exact
branch topology, then requires exactly the deep and verifier selections from a
trusted caller. Sequential mode checks the explicit vendor pair before either
turn and again after the final callback settles, immediately before graph replay
and consensus; a changed pair aborts the run even if independently valid. The
canonical tier-sorted snapshot makes reversal of the same pair harmless.
Concurrent mode checks the pair after both callbacks settle.
Each synthetic callback receives a separate copy of the same small PR input, never
the other callback's finding. Sequential callbacks run one at a time; the completion
order option simulates either order of recorded completions, not concurrent execution.
Graph replay prevents consensus and finish on failed required work. Each branch
reads the `vote` property once at the branch boundary and accepts only `agree`,
`disagree` or `abstain`. Missing, non-object, array, invalid or throwing vote
outputs are recorded as failed required turns so consensus and finish remain
prevented. The consensus operation retains disagreement and evaluates a
synthetic finding; acceptance is not merge approval. Run the smoke with
`pnpm --filter @ctr/model-registry exec vitest run test/dual-preset.test.ts test/dual-turn-overlap.test.ts test/dual-invalid-vote-replay.test.ts --maxWorkers=1`.

This is offline fixture evidence, not an interpreter, a real provider call or the
corpus smoke set. The caller must provide authoritative canonical identities and
provider fingerprints; this runner cannot establish their trust, tenant authorization,
or model availability. Production engineering must integrate trusted selection,
revalidate on fallback and dispatch, enforce isolation during real execution, and
run the corpus and live-provider checks. The original specification remains unavailable,
so the owner must reconcile section parity and acceptance when it is available.
