# Incremental workflow and bound result history

`runIncrementalWorkflowSmoke` exercises the pinned incremental workflow graph
with synthetic specialist and verification callbacks. Each push supplies its
base and head, the complete changed path list, complete specialist path scopes,
and the current finding set. A rename selects specialists scoped to either its
old or new path. Every open finding is sent to verification at the push head,
including findings whose files are outside the changed paths; closed findings
are not verified.

The workflow's two callback results have different meanings. A completed
specialist response confirms execution identity and head; the caller may then
record its specialist outcome as a `HistoricalResult`. A verification response
records whether a finding remains open or is closed at that head. It is not a
specialist result and must not be used to satisfy required specialist work.
These synthetic runs do not publish, persist history, or call models.

After a push, `readBoundResultHistory` accepts only a complete snapshot for the
requested tenant, repository, and pull request, and checks the authoritative
head both before and after the asynchronous read. It projects all records for
visibility while marking records from earlier heads stale. Only current-head
specialist results contribute to the conclusion: a blocker from an older head
remains visible but cannot block the new head, and any missing required current
result makes that conclusion incomplete. If another push advances the head
during the read, the reader returns `changed_head` rather than a projection for
the stale request.

The focused test runs two pushes through the pinned graph: a rename selecting
both path owners and a later change selecting a different owner. It verifies
new-head verification for an unaffected open finding, distinct verification
and specialist records, stale blocker visibility, missing current work, and a
push racing an asynchronous history read. Callers still own the trusted
complete inventory, authoritative head source, required specialist roster,
durable storage, finding lifecycle, and any publication-time authorization.
