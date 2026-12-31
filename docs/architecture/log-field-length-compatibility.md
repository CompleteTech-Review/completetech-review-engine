# Structured log field length compatibility

`compareLogFieldLengthCompatibility` compares caller-normalized before and after inventories. Each exact event and dotted field path can declare one producer maximum and multiple consumer maxima. A comparison is made only where both sides provide explicit bounds in the same unit (`bytes` or `characters`); absent bounds and cross-unit pairs are unknown. For multiple consumers, the smallest accepted maximum is used, and the source locations of consumers tied at that restrictive bound are retained.

A diagnostic requires an after-state mismatch and either a previously compatible field or a changed bound. It reports whether the producer widened, the consumer narrowed, or both, and distinguishes a newly incompatible pair from a mismatch already present before. Equal limits are compatible. Diagnostics are deterministic and retain producer and restrictive consumer source locations without storing sample log values.

Inputs are capped at 10,000 field entries and 10,000 consumers; output is capped at 20,000 diagnostics. Invalid names, locations, units, duplicate event and field paths, duplicate consumer IDs per field, and invalid bounds throw a generic `invalid input` error. An incomplete inventory yields an inconclusive result after both inputs are validated.

This is an offline declaration comparison. It does not infer bounds, compare bytes with characters, inspect emitted log samples, calculate event cardinality, or use ingestion statistics. Inventory completeness and provenance remain the caller's responsibility.
