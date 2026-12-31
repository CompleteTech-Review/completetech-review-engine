# Protobuf extension field number collisions

`diffProtobufExtensionCollisions` compares caller-normalized extension inventories. Each entry identifies the declaring extension by fully qualified name and records its fully qualified extendee, field number, and optional source location. It does not parse or compile schemas, resolve imports, or select release policy.

A collision is keyed by `(extendee, field number)`, so equal numbers on different messages are independent. Every distinct pair of declaring names in a group is reported. Exact repeated observations of a declaration are collapsed; repeated declarations with different extendees, numbers, or source metadata are rejected as invalid input.

A pair present in the after inventory is `pre-existing` when that same pair already occupied the same extendee and number in the before inventory. Otherwise it is `new`. Declaration identity is its fully qualified name, so moving one declaration into another declaration's extendee and number reports a new pair. A rename without coexistence does not create a collision.

If either inventory is incomplete or unknown, the result is inconclusive and collision diagnostics are suppressed because imports may be missing. Inventory status diagnostics identify the side and evidence remains `static_tool`. Field numbers must be positive protobuf field numbers, exclude the reserved 19000–19999 range, and fit the protobuf maximum. Output ordering is stable under input permutation.
