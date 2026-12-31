# Log field flattening collisions

`compareLogFieldFlatteningCollisions` compares two bounded, caller-normalized
inventories. Each inventory carries its source version and source ID, and each
consumer declares an ID, a separator, and `joinSemantics: 'unescaped'`. Each
event supplies a complete set of canonical field paths as segment arrays.

For each consumer and event, the comparator joins each path's segments with the
declared separator and groups distinct paths that produce the same name. It
reports an after-version collision group when that flattened name did not have
a collision in the before-version for the same consumer, event, and separator.
Groups and paths are sorted, so declaration order does not affect diagnostics.
Identical leaf names below different parents remain distinct unless their
complete joined paths match. For example, with `.`, `['a.b']` and `['a', 'b']`
collide, while `['left', 'id']` and `['right', 'id']` do not.

Inventories must be marked complete. A consumer event mapping marked `escaped`
or `unresolved`, or an incomplete inventory, makes the comparison
`inconclusive`; the comparator does not guess an escaping or flattening policy.
Inputs must be plain objects and stay within 100 consumers, 1,000 events,
20,000 paths, 16 segments per path, and 256 characters per segment. Invalid or
oversized input throws `invalid input`.

The output includes both source IDs and versions. Diagnostics contain schema
field names only, never log payload values. This is an offline static
comparison with evidence ceiling `static_tool`; it does not execute collectors,
inspect payloads, or claim that any vendor uses the declared flattening rule.
