# Structured log enum compatibility

`compareLogEnumCompatibility` compares caller-normalized finite string domains for
retained event fields across complete producer snapshots, against explicitly
supplied consumer expectations. Producer and consumer declarations include source
references. Values are deduplicated within each domain, and a comparison is
keyed by event, field and consumer.

For each closed consumer expectation, the result counts unique values outside its
accepted domain in the before and after producer snapshots, plus the count newly
outside in the after snapshot. A mismatch present before is `existing-mismatch`;
any newly producible outside value makes the finding `regression`. Removing
outside values reduces the after count and is not itself reported as a regression.
References point to after-snapshot declarations that remain outside the consumer
domain. Evidence contains no values or log samples. Findings and references are
sorted deterministically.

An incomplete producer snapshot makes the entire comparison inconclusive. An
open consumer expectation or an event field absent from either producer snapshot
produces an inconclusive finding for that event, field and consumer. Only an
explicitly closed consumer contract and complete producer snapshots support a
definitive mismatch classification. Duplicate producer values count once while
their distinct declaration references are retained. Duplicate event, field or
consumer identities are rejected.

This is a bounded, pure static comparison. It does not inspect live telemetry,
fetch schemas, publish contracts or claim runtime behavior. Snapshot provenance,
normalization and binding to reviewed source remain the caller's responsibility.
