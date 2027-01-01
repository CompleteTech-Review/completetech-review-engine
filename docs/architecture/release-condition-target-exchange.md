# Release condition target exchange

`compareReleaseConditionTargetExchange` compares the effective package export
target for caller supplied import or require profiles on two revisions. A finding
requires the same package subpath to resolve to two distinct packed files before,
then those exact files to be reciprocally exchanged between the same two profiles
after. Different subpaths stay independent even when they resolve to one file.
Condition order is respected, including nested condition maps and their `default`
branches. A reorder with unchanged effective targets is not an exchange.

The resolver accepts ordered condition objects, relative file targets and arrays
of string file targets. In arrays it selects the first candidate present in the
revision's explicit packed file inventory. Arrays containing nested condition
objects or further arrays are outside this supported subset and are rejected.
The caller marks each profile complete and supplies its mode and additional active
conditions. An incomplete profile or file inventory makes the result inconclusive.
An unavailable matching branch is reported as an unresolved export; a selected
file missing from the inventory is reported separately as a missing target.
Removed subpaths do not participate. Limits are 500 subpaths per revision, 1,000
condition entries per subpath, 16 levels of nested conditions, 100 profiles, 10,000
packed files, 128 characters per profile name and 512 characters per path.

Evidence is `static_tool`: the result records package, subpath, profile names and
both before and after resolutions. It does not import package code, inspect live
filesystem state, parse a manifest, verify revision identity, or prove that the
caller supplied complete or accurate inventories and profiles. The helper is
internal to `@ctr/evidence` and has no runtime wiring or public package export.
