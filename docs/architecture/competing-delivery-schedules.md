# Competing delivery schedules

The worker test runs two independently clocked five-minute schedules against one
in-memory delivery history and one shared atomic claim store. Both schedules first
observe the same eligible failure for each app. One schedule pauses after its
observation; the other records the unresolved request and dispatches it. When the
paused schedule resumes, its claim rechecks authoritative history under the shared
`(app, delivery ID)` lock and cannot dispatch a duplicate. Review and Planner use
the same numeric delivery ID, while their attempts and unresolved requests remain
independent.

The controlled fixture then observes both requests as unresolved, settles Review
as successful, and settles Planner's request as failed. Planner becomes eligible
for another accepted request while Review stays stopped by confirmed success. A
metrics promise holds one scheduler inside an active run while its stop is awaited;
the other scheduler continues its tick and then shuts down independently.

The fixture assumes a shared store serializes all operations for each app and
delivery pair and that recording a request identity is durable before send. Its
fake sender acknowledges immediately, and its fake clocks advance only when the
test asks them to. This verifies schedule coordination, claim revalidation,
per-app identity, accepted counts and stop draining offline. It does not verify a
production store, cross-process durability, GitHub REST behavior, Temporal or
service activation, real-time interval behavior, or exported OpenTelemetry data.
