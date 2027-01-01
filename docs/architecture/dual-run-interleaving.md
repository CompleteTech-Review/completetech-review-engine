# Independent dual smoke across simultaneous reviews

`dual-run-interleaving.test.ts` starts two `runIndependentDualSmoke` calls with
the same parsed workflow document. The reviews have separate PR markers and
distinct canonical deep/verifier selections. Deferred synthetic callbacks make
all four turns overlap: in the first schedule review A's deep turn and review
B's verifier turn settle first, then B's deep and A's verifier turns settle.
The reviews use opposite vote patterns. Their graphs and consensus results are
each compared with an isolated run using the same document, selection pair,
input and vote results. Every callback input is recorded and checked against
its own PR marker, which also detects any input copied from the neighboring
review.

The second schedule changes only review A's trusted selection after its first
turn settles. Once both branches finish, A rejects selection drift while B
completes with its expected graph and consensus. A separate one-branch failure
control verifies that a failed required turn prevents consensus and finish.

This remains offline smoke evidence. It uses synthetic callbacks and the
checked-in example document; it does not call providers, write to the model
registry, prove tenant authorization, or establish trust in caller-supplied
canonical identities. Live-provider, registry and corpus acceptance remain
open for their respective owners.
