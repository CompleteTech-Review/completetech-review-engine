# Offline import layer direction drift

`compareImportLayerDirectionDrift` compares two complete, caller-normalized direct
import graphs with one independently supplied module-to-layer assignment. Module
names and layer names are exact, case-sensitive safe identifiers using the
`import-boundary-delta` path convention. Both graphs must have the same module
inventory, and ownership must assign every module exactly once. The helper does
not infer layers from paths, extract imports, choose an allowed direction, or
run a graph tool.

For each unordered pair of layers, the result reports at most one finding. A
`new-reverse-direction` finding requires one direction to exist in the base and
head graphs and the opposite direction to be present in head; the two witnesses
can use different module pairs, and no module cycle is required. If both
directions already existed in base and remain in head, the finding is
`pre-existing-bidirectional`. Layer-local edges are ignored. A removed forward
direction does not establish reverse-direction drift. Pairs for which both
directions are newly added are not classified as a reverse-direction regression.

Edges are deduplicated. Witnesses use the first source and target in code-unit
order, and findings are ordered by layer names and status. Inputs are not
mutated. Graphs accept at most 1,000 modules and 10,000 import entries each;
ownership accepts at most 1,000 entries. Identifiers are limited to 512
characters and reject empty, `.` and `..` path segments. Malformed data,
duplicate module or ownership entries, dangling imports, inconsistent graph
inventories, and ownership that claims completeness but omits or adds modules
fail with `invalid normalized input`. A graph or ownership record marked
incomplete returns `status: incomplete` with no findings, which is distinct
from a complete comparison with an empty findings list.

Results carry validator version `1.0.0` and an evidence ceiling of
`static_tool`. This offline comparison does not authenticate graph provenance,
ownership provenance, or the completeness claims; callers must establish those
facts. It emits no architectural policy decision and has no runtime wiring.
