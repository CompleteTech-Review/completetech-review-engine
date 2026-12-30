# Structured log field requiredness

`compareLogFieldRequiredness` compares two caller-normalized consumer contracts and a bounded inventory of producer contracts. Each event name is the stream key. A producer participates only when its `bindings` explicitly includes that stream; its `identity` identifies the producer across schema versions.

The comparator reports fields that changed from optional or absent to required in the consumer. Paths are arrays of exact field-name segments, so a literal field named `a.b` differs from nested fields `a` then `b`. For each reported path, `optionalProducers` lists identities for complete bound schemas that contain the same path and primitive type as optional. `unresolvedProducers` lists bound identities with incomplete schemas, a missing path, or a type mismatch. Multiple versions of one producer are evaluated individually and identities are deduplicated and sorted in the result. If no producer declares the stream binding, `producerCoverageOmitted` is true.

Inputs support normalized nested structured-log contracts with event and field names, primitive or object field types, requiredness, contract versions, inventory completeness, producer identities, and explicit stream bindings. Duplicate event names, field names, bindings, or producer identity/version contracts are rejected. Input sizes and nesting are bounded; the result is sorted deterministically.

The analyzer does not inspect log values, query registries, infer bindings, observe delivery, or establish that a producer emitted or failed to emit an event. An absent producer path is unresolved schema coverage, not evidence of a delivery failure. Results carry a `static_tool` evidence ceiling. They are static comparisons of supplied declarations only.
