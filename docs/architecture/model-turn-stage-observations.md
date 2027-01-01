# Model turn and context transform stage observations

The run-bound model node dispatcher exposes an opt-in `dispatchObserved(input,
clock)` entry point alongside its existing `dispatch(input)` method. It uses the
captured tenant and run IDs for the observation and the existing stage observation
wrapper for validated workflow and node identity, deterministic start and finish
times, and terminal status. Its clock is checked before a handler runs. Invalid
start times therefore have no executor or storage side effects, and the dispatch
claim is released on every exit path.

Both entry points share the dispatcher’s material store, handler overrides, active
claims, and terminal claims. A node claimed or completed through either entry point
cannot execute again through the other. Model turns and context transforms use the
same bounded material handling as ordinary dispatch; observations return metadata
only and contain no stored content, transcripts, prompts, or handler error text.
Completed ledger replays return the original `already_completed` result without an
observation. Executed failures, including timeouts and failed material storage,
return an observation with terminal `failed` status.

This remains in-memory synthetic execution evidence. The caller still owns durable
serialization and atomic persistence of completion records and outputs.
