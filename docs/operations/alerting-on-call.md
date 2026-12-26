# Alerting and on-call response (proposed)

This is an offline source inventory and a proposed operating model for #712. It
is not an adopted schedule, a deployed alert inventory, or evidence of paging.
The operating owner must approve the rotation and configure and verify routing
before relying on it. The [SLOs](runtime-slos.md) are engineering objectives
pending adoption; alert thresholds and production measurements remain upstream
work under #711.

## Checked-in alert inventory

| Source                                                               | Signal and route                                                                                                                                         | Runbook and limitations                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`dlq_visible`](../../infra/terraform/modules/webhook-queue/main.tf) | SQS DLQ visible count >= 1; CloudWatch ALARM action uses the caller's SNS topic. Period, evaluation count and missing-data policy are deployment inputs. | [Webhook queue response](webhook-queue.md#alarm-and-response). The alarm description carries this link. No subscription, notification on OK or insufficient data, deployment, or delivery to a person is established here. |

This inventory covers checked-in infrastructure alarm definitions, not alerts
configured outside this repository. Search the deployment's CloudWatch, Grafana,
vendor and paging configurations before release; record each alert, destination,
owner and reachable runbook link, including missing-data and no-data conditions.
The operating owner must reconcile those systems and repeat the check when alert
rules change. The SNS message format and recipient access to the repository link
must be tested in the target environment; copy an accessible approved runbook URL
into downstream routing if the alarm description is not delivered.

The dashboard's backlog, agent-failure and false-positive guidance describes
operator investigations, not configured alert rules. Spend anomaly codes are
returned and logged by library code, not demonstrated paging rules; see
[spend telemetry](../architecture/spend-telemetry.md). If an operator configures
alerts from those signals, each must link a suitable runbook and be added to the
live inventory. No provider outage, lost webhook, stale head, agent failure, SLO,
or missing-telemetry alert is demonstrated by the checked-in alarm above.

## Proposed rotation and handoff

Proposal for owner adoption: continuous coverage with a primary and a distinct
secondary, rotating weekly at a mutually agreed UTC handoff time. The owner
selects eligible responders, start time, schedule location, contact methods,
acknowledgement and escalation deadlines, incident authority, and coverage for
leave and holidays. Until those are set and responders accept assignments,
coverage is unconfirmed. Never put private contact details in this repository.

1. The schedule owner publishes the current and next primary and secondary in
   the approved operator directory and arranges a substitute before an absence.
   The outgoing primary briefs the incoming pair on active incidents, alert
   health, pending recovery, safe evidence references and unresolved risks.
2. The primary acknowledges a page through the approved system, records the
   incident and follows its linked runbook. If acknowledgement or mitigation
   misses the owner's deadline, the paging system escalates to the secondary;
   if neither responds or the incident exceeds their authority, escalate to the
   designated incident lead and service owner through the approved directory.
3. The incoming primary explicitly accepts handoff; until then the outgoing
   responder remains responsible and escalates a missed handoff. During an
   incident, transfer command and outstanding actions explicitly. Record times,
   actions and independently verified outcomes using the approved incident record.
4. The owner tests primary and secondary delivery and escalation, exercises a
   handoff, verifies access to each runbook, and reviews the schedule and alert
   inventory regularly. Record results and gaps in the approved system. A test
   of a configuration alone does not demonstrate that a person was reached.

## Investigation and escalation

- **Delayed review or missing acknowledgement:** use the [first-review guide](first-review-alert-runbook.md#triage-and-evidence)
  and [webhook queue response](webhook-queue.md#alarm-and-response). Check ingress,
  outbox, queue and worker separately. Acknowledgement and execution do not prove
  publication; missing telemetry is unknown.
- **Provider or agent failure:** inspect the affected tenant's authorized
  [dashboard](review-telemetry-dashboard.md#panels), worker health and bounded
  error categories. Escalate provider or worker outages to the designated owner;
  do not assume retry or fallback succeeded. Confirm recovery through independent
  evidence of the affected outcome.
- **Stale commit or missed webhook:** compare authorized delivery and run metadata
  with the current pull request head. Follow the queue guide for safe recovery;
  do not publish a result for an unverified head or blindly replay deliveries.
- **Possible credential compromise or spend anomaly:** use the [incident-control
  handoff](incident-control-handoff.md) and escalate to the authorized incident
  owner. Its source contracts do not establish a deployed stop or revocation.

Preserve only approved, bounded diagnostic evidence; exclude payloads, secrets and
review content. Escalate when evidence is absent or recovery is uncertain. Do not
claim a review was published without a verified receipt for the same run and head.
