# Balanced selected graph replay

The focused Vitest suite parses the checked-in Balanced example and independently
constructs the two graph choices: the complete standard and verification graph,
and the validated bypass projection with `verify` removed and `finish` depending
on `standard`. For each decision it hashes the selected graph's JSON serialization
and replays every successive successful trace prefix through
`replayWorkflowGraph`. The assertions cover each next ready node and the final
terminal result, including the selected digest returned by the smoke runner.

The suite also replays the bypass trace's `start` and `standard` prefix against
the full graph: `verify` is still ready there. Adding the bypass `finish` record
to that full graph is rejected because `verify` has no successful record. Thus
the bypass trace cannot certify verification on the full graph. Failed standard
and verification handlers, along with a rejected or nonboolean decision, are
covered; failure and invalid-decision paths do not mark unexecuted nodes as
successful.

This is in-memory smoke replay of synthetic handlers and the checked-in example.
The digest is locally recomputed from JSON serialization, not a canonical or
durable pinning protocol. It does not establish provider behavior, a verification
threshold, corpus coverage, approval quality, or durable execution.
