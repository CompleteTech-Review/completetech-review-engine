# Project additions readback integration

`packages/planner/test/project-additions-readback.test.ts` exercises the offline
boundary between `readProjectInventory` and `planProjectAdditions`. Its
deterministic source paginates fields, nested options, and views, then repeats
the read with a different page size after applying the proposal to a cloned
in-memory customer Project. The test does not use GitHub transport or write to
a remote Project.

The first observation includes customer fields and settings, a customized
Hierarchy view, an unrelated customer view, and a Specialists field with only
one expected option. The proposal adds missing fields, options, and default
views while retaining existing IDs and customer settings. Synthetic IDs are
assigned to additions; the second complete observation must plan no operations
and must resolve Specialists to the observed option IDs.

The same test bounds the failure cases: a reader that cannot finish pagination
rejects without returning an inventory, while a field with an incompatible
type is reported as a conflict and gets no replacement field or options. This
demonstrates planner behavior against deterministic in-memory observations. It
does not establish remote write behavior, authorization, or GitHub API
capabilities; those remain responsibilities of a future integration workflow.
