# Analytics property rename collisions

`compareAnalyticsPropertyRenameCollisions` compares explicit, event-scoped
source-to-destination property mappings with caller-normalized call-site
inventories. A collision is reported only when at least two distinct source
properties map to one destination property for the same event and occur
together in one retained call site. Identity mappings must be supplied
explicitly. Property names shared by separate events remain independent.

Each collision lists the sorted source names, destination name, and one
deterministically selected call-site location proving co-occurrence. Separate
call sites do not prove a merge. Conflicting mappings and emitted properties
without mappings produce diagnostics and make the result inconclusive. The
caller completeness flag also makes the result inconclusive when false. Clean
results are distinct from incomplete inputs.

Inputs are bounded to 10,000 mappings, 1,000 emissions, and 10,000 emitted
properties. Event and property names use the analytics identifier format;
locations use bounded relative POSIX-style paths and positive line numbers.
Duplicates and malformed inputs are rejected. Output ordering is deterministic,
and inputs are not mutated.

All results and diagnostics are capped at `model_inferred`. This helper only
compares caller-supplied normalized metadata. It does not infer mappings from
names, inspect application code, establish branch exclusivity, collect or
verify telemetry delivery, or prove inventory completeness. The caller must
provide accurate event-scoped emission inventories and explicit mappings.
Runtime wiring and any evidence-level promotion remain open.
