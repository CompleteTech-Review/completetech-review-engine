# Repository rename during installation suspension

`packages/db/test/renamed-suspended-repositories.test.ts` exercises repository
identity and routing through the owned installation lifecycle fixture. It starts
with two repositories bound to one Review installation, applies suspension, and
resumes from a complete active observation. The observation retains GitHub
repository ID `301` under a new name and omits sibling ID `302`.

The test reads the repository rows directly to verify that ID `301` keeps its
internal row ID and receives the new full name, while ID `302` keeps its
historical row but loses this installation's binding. A fresh snapshot admission
for the retained internal ID receives the current name. Admission for the
out-of-scope sibling fails with `missing_binding`.

After resumption, the test replays both the initial two-repository observation
and the suspension delivery. Each returns its original receipt result without
changing current revision `3`, active state, repository names, or bindings. It
checks the lifecycle receipt table directly and confirms exactly one receipt for
each applied transition.

This proves the database lifecycle, binding, admission, and replay behavior with
owned fixture roles. It does not exercise GitHub delivery, automatic routing,
account discovery, transfer to a different tenant, or live webhook behavior.
It also does not prove cancellation of work that was already running when
suspension committed.
