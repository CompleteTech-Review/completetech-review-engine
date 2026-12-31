# Open-PR sweep reader lifetime

Each `run()` of `createOpenPrSweep` captures its inventory and admission contract
once at the start of the run. Previously, the coordinator counted the paged
readers up front but continued to read reader and `enqueue` properties from the
mutable `ports` object after asynchronous boundaries. Mutating or removing those
properties mid-run could switch a sweep from paged readers to legacy iterators
or route heads to a different admission callback.

At run start, `captureRunPorts` reads `installationPage`, `repositoryPage` and
`openHeadPage` once:

- If all three paged readers are defined, the run binds to paged mode and also
  captures `enqueue` once, without reading legacy `installations` or
  `openHeads`.
- If only part of the paged set is defined, the run fails immediately with
  `failed: 1` without reading legacy iterators or `enqueue`.
- If none of the paged readers are defined, the run binds to legacy mode and
  captures `installations`, `openHeads` and `enqueue` once.

Captured callbacks are invoked with `ports` as their receiver (`call(ports, ...)`),
preserving object-method state. Mutations to `ports` during an active run do not
affect that run's reader family, reader callbacks or admission callback. A
subsequent run captures the current `ports` properties, allowing replacement
readers and admission ports to run and reuse previously admitted heads.

Page budgets, overlap protection, partial configuration failure and per-row
recovery are unchanged. Production scheduling, live GitHub pagination and
durable storage remain outside this offline coordinator.
