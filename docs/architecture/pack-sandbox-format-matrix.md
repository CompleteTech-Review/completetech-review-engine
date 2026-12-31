# Tool-pack sandbox format matrix

`packages/evidence/test/pack-sandbox-format-matrix.test.ts` exercises the
validated tool-pack declaration through `runToolPackReport`, the offline
`createOfflineToolPackExecutor` adapter and the evidence normalizers. Its
recording fake session runs once per supported format: SARIF, JUnit, LCOV,
Cobertura XML, ESLint JSON and Vitest JSON. Each case checks the selected tool
and version, configuration reference, read-only snapshot binding, report byte
ceiling, budgets, receipt and normalized tool identity. The two JSON cases also
check that executed origin comes from the trusted runner bridge.

The same suite pairs plausible report payloads with each other format's
normalizer and expects real normalization to reject the mismatch. It verifies
that session disposal completes before ingestion, a failed session cannot
ingest, and malformed SARIF bytes cannot produce returned clean evidence.
Finally, an LCOV cache hit reuses root-independent report bytes without
acquiring a second session; normalization runs again with changed lines from a
different request and yields the corresponding coverage evidence.

These are deterministic offline tests. The recording fake establishes that the
adapter forwards its pinned request and obeys its lifecycle contract; it does
not establish that a microVM or gVisor actually ran a tool, that a report came
from the selected executable, or that production storage and sandbox services
work. The real normalizer functions are exercised, while the test ingestion
port returns their normalized value directly. Live isolation, trusted
configuration resolution and service-backed storage remain unverified.
