# Aggregate annotation input stability

`createAggregateCheckLifecycle.complete` reads the optional `annotations` property once and builds an ordered snapshot before starting the check-run transition. Each entry is copied into that snapshot and validated before any writer call. A missing list is treated as empty; sparse arrays, invalid entries, and exceptions raised while reading the list or its fields reject with a `configuration` error.

Input rejection happens before the lifecycle becomes busy, performs readback, or consumes the transition. A caller can therefore retry with a valid payload. Once accepted, later caller mutation cannot change the annotations sent after asynchronous readback. The lifecycle preserves input order and duplicates, passes the full snapshot to the writer, and retains the same bounded completion output, conclusion, and dashboard URL.

`packages/review/test/aggregate-annotation-input-stability.test.ts` covers unstable getters, delayed readback, malformed snapshots, retry behavior, duplicates spanning the writer's 50-item batch boundary, and completion metadata. REST batching and ambiguous write recovery remain governed by the existing annotation delivery contract. These recording-writer tests establish offline lifecycle behavior only; live GitHub acceptance remains unverified.
