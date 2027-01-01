# Staggered human gate deadlines in replay

This focused case uses a four-node document: a successful trigger fans out to two
human gates, and a finish node joins both branches. Both gates have a 100 ms timeout.
The first checkpoint starts `gate-a` at 1000 (deadline 1100); the second starts
`gate-b` at 1020 (deadline 1120). Each checkpoint is JSON serialized and restored
before its observation is replayed. The signals carry the run ID, node ID and an
allowed role check pinned to that gate's configured role.

In the boundary case, `gate-a` observes its authorized signal at 1099 and completes.
`gate-b` observes its authorized signal at 1120 and becomes incomplete because the
window excludes the deadline. Replaying the branches in either order, and then
swapping which identity gets the earlier start and in-time observation, must produce
the corresponding independent `transitionHumanGate` states and completion records.
The join is prevented and never runnable when either branch is incomplete. The
control case sends both signals in time (1099 and 1119); both states complete and
the join becomes ready. The ledger record sequence follows the chosen replay order,
while each expected ledger is derived independently from the transition results.

This is an offline proof of deterministic pure replay over explicit timestamps,
serialized state, role-check values and ledgers. It does not establish that the
role checks were made by an authenticated caller, that timestamps are trusted, or
that concurrent signal and timeout deliveries are atomically serialized in a live
worker. Durable wake-up, persistence and GitHub publication remain integration work.
