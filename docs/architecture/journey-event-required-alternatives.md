# JourneyWise event required alternatives

`compareJourneyEventRequiredAlternatives` is an internal offline comparison of
caller-normalized event emissions against explicit exactly-one property groups.
Each snapshot supplies a schema revision, event inventory, groups, and emission
call sites. A group names an event, a stable group identifier, and at least two
declared properties. No exclusivity is inferred from names, types, or required
flags.

The helper matches retained emissions by event, schema revision, relative path,
and line, then matches a group by event and group identifier. It reports a
`none-present` or `multiple-present` diagnostic only when the newer snapshot
violates a group that had exactly one member present in the matching older
emission and has the same explicit group membership. Corrected calls and new or
moved call sites are not regressions. Optional properties outside a group do
not affect the result. A dynamic spread with no known group member makes the
result inconclusive because a member may be supplied dynamically; known
multiple members remain definite.

Diagnostics include property identifiers only, never emitted values. Inputs
follow the call-site path, line, identifier, duplicate, and size validation of
`analytics-event-emissions.ts`; the underlying emissions helper validates each
snapshot. Diagnostics sort by code, event, group, path, and line. Both
snapshots must provide explicit group metadata. Incomplete inventory coverage
marks the result inconclusive. A schema revision change intentionally prevents
matching across snapshots.

The supported subset is caller-normalized static property presence and explicit
exactly-one groups. This does not execute application code, inspect dynamic
spread contents, prove extraction completeness, or establish that an event was
sent at runtime. Results remain `model_inferred`. Shared exports, runtime
wiring, and evidence ceilings are unchanged.
