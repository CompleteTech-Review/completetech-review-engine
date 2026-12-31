# Log consumer parent presence

`compareLogConsumerParentPresence` compares explicit consumer path requirements
with two versioned, caller-normalized schema inventories. Paths are arrays of
segments, so a literal key such as `payload.user` is distinct from the nested
path `payload` → `user`. Each declared schema field records whether it is
required. A path is guaranteed present only when its leaf and every declared
ancestor are required.

The comparator reports a retained, required leaf when its required path becomes
conditional because an ancestor changed from required to optional. It reports
the first newly optional ancestor and emits a separate diagnostic for each
consumer that explicitly requires that path. Direct leaf changes or removals
are left to the nested-field comparator. An ancestor that was already optional
does not create a new finding, and unrelated sibling paths do not match.

Both inventories must be complete for a complete result. Missing events,
leaves, or ancestor declarations are inconclusive because the comparator cannot
establish effective requiredness. Malformed input and paths deeper than eight
segments are rejected. Consumer identifiers and schema versions are copied into
findings. The comparator uses only static declarations and caller-supplied
requirements: it does not collect log samples or infer consumer behavior from
names. Its evidence ceiling is `static_tool`.
