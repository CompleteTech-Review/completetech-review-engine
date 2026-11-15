# Trusted V1 manifest record store

This is a bounded internal record store for the replacement V1 schema, not original
§6A recovery, authorization, reference resolution, or evidence of an executable agent.
The trusted composition root provisions a global catalog pool, fixed schema and text
registrar; manifest input supplies none of those. The store does not own or close the
external pool and creates no grants. The registration role needs SELECT, INSERT and
UPDATE on at least one column for `FOR SHARE` (for example, UPDATE on `id`); provision
and qualify the minimum capability separately. A type or this API is not a database
security boundary.

Only exact key/version is supported. Both input and rows are V1 validated and detached;
key, version and name must agree and the checksum must match. New records use the
versioned domain and canonical encoding in the reviewed issue 788 contract. Matching
legacy checksums do not establish historical provenance; nonmatching rows fail closed
and are not rewritten. Same verified content converges, differing verified content
conflicts. Registration locks the selected row through commit; privileged direct SQL
can still alter an unreferenced row later. Later reference binding and executable
rubric, preset, workflow and output resolution require a separate design.

The store assumes a responding driver. It awaits actual rollback on failure and
attempts to discard uncertain sessions, and returns unavailable on ambiguous commit;
it does not promise bounded checkout, driver drainage or cancellation. No public HTTP,
production grant, provider permission, legacy mock replacement or full issue 788/419
acceptance follows. Original §6A remains unavailable. Base 7fc was accepted after all
five push workflows, eight CI jobs and fresh artifact checks passed (comment 6895827447);
this registry source remains unqualified.
