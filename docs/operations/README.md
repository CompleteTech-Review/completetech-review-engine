# Operations

| Document                                                       | Purpose                                                                          |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [alerting-on-call.md](alerting-on-call.md)                     | Alert inventory, response guidance and proposed on-call rotation                 |
| [agent-manifest-rotation.md](agent-manifest-rotation.md)       | Manifest immutability, rotation, index coverage and stage-value convention       |
| [branch-protection.md](branch-protection.md)                   | Main ruleset, required checks, apply/verify commands and the open review gate    |
| [container-images.md](container-images.md)                     | Image build/push, tags, digests, SBOM/provenance and registry access             |
| [environment-substrate.md](environment-substrate.md)           | Dev/staging Terraform source, offline checks and remaining deployment acceptance |
| [incident-control-handoff.md](incident-control-handoff.md)     | Incident escalation, source boundaries and evidence handoff (draft)              |
| [image-verification.md](image-verification.md)                 | Verifying the signed build-provenance attestations on the GHCR images            |
| [review-telemetry-dashboard.md](review-telemetry-dashboard.md) | Queue, agent-failure and false-positive dashboard and operator response steps    |
| [runtime-slos.md](runtime-slos.md)                             | Engineering SLOs, telemetry limits and pending production and on-call evidence   |
| [webhook-queue.md](webhook-queue.md)                           | Webhook queue deployment boundaries, alerts and recovery                         |
| [publisher-queue-rehearsal.md](publisher-queue-rehearsal.md)     | Opt-in local Temporal rehearsal with separate orchestration, review and dry publisher queues |

- [Persisted mock execution](persisted-mock-execution.md): explicit offline worker execution with immutable tenant-bound receipts.

- [Snapshot admission](snapshot-admission.md): GitHub capture and immutable tenant snapshots.

- [Queue-to-Temporal local reference](queue-temporal-reference.md): local consumer and verified workflow handoff.

- [Incident-response tabletop](incident-response-tabletop.md) covers synthetic containment evidence and timing; the [offline drill record](incident-drill-offline-718.md) records an unverified rehearsal and lessons.

- [History retention rehearsal](history-retention-rehearsal.md): synthetic local FK and hold decision exercise.

- [Local workflow DAG load exercise](local-workflow-load.md): opt-in bounded offline replay/dispatch timing exercise and measurement limits.

- [Planner issue form setup](planner-form-setup.md) shows how to add the three scope questions through a reviewed repository change.

- [Customer support and status page readiness](support-readiness.md): owner decisions and launch evidence still needed for support and status.

- [Provider outage replay test](provider-outage-replay.md): offline restart and retry evidence and its boundaries.
