# ModelGuard required output schema cycles

`analyzeModelOutputRequiredCycles` examines one decoded object schema offline.
The bounded subset supports explicit object types, named definitions in `$defs`,
local references of the form `#/$defs/Name`, required property lists, and the
primitive types `string`, `number`, `integer`, `boolean`, and `null`. Inline
objects are followed until a named reference is encountered.

A required cycle reachable from the root means every finite object would need a
further object along the witness properties. The result reports a deterministic
cycle witness with the definition and property path for each reference edge.
Cycles that include optional properties are reported as optional recursion;
cycles in definitions not reachable from the root are reported separately as
unreachable cycles. These categories do not claim that optional recursion
prevents finite output.

Nullable alternatives, composition keywords, missing or external references,
malformed schemas, non-JSON input, and inputs over the traversal limits produce
one `inconclusive` diagnostic whenever they could affect the proof. The limits
are 20,000 decoded values, depth 32, 1,000 keys per container, and 512 UTF-16
units per string or key. Evidence is capped at `model_inferred`; this helper does
not validate runtime model output, resolve external references, or send prompts
to providers.
