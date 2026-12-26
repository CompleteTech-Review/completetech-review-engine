# Webhook queue operations

The `infra/terraform/modules/webhook-queue` child module describes one standard
SQS source queue, its standard dead-letter queue (DLQ), and a CloudWatch alarm.
The accepted AWS, Terraform and SQS architecture is recorded in
[ADR 0008](../adr/0008-hosting-platform-and-iac.md). This source has not been
deployed or validated against an AWS service; deployment requires separate
authorization and parameters. Issue #895 requires separate evidence of
persistence, poison-message transfer and an alert reaching people. Issue #292
also remains open, including persistence before acknowledgement and load evidence.

## Acceptance evidence for issue #895

The queue selection is already made in ADR 0008. The repository contains the
`@ctr/queue` adapter, the source and DLQ module, and the alarm wiring described
below. The local contract in `packages/queue/test/contract.test.ts` exercises
client recreation, visibility, deletion, poison-message transfer and redrive
against a local SQS service. Client recreation is not a service restart, and a
local emulator does not establish AWS durability or delivery of an alert.

The issue's recorded LocalStack 4.2.0 host-mode investigation reported a passing
contract test but did not demonstrate persistence across a service restart: the
synthetic queue was absent after restart with persistence requested. This was an
earlier investigation, not a result reproduced by this document. Both issue
acceptance criteria remain open pending deployed evidence.

For acceptance, the deployment owner must identify the account, region, isolated
environment and approved alert destination; the platform maintainer must deploy
and review the queue, redrive policy, alarm, access and notification configuration.
In an authorized environment, the operator should record sanitized evidence that:

1. A synthetic reference accepted by the source queue remains available after a
   consumer restart and can be processed and acknowledged; distinguish consumer
   restart from any service-level durability evidence and document the scope.
2. A controlled poison reference reaches the DLQ after the configured receive
   limit, the alarm enters ALARM, and the approved recipient actually receives
   the notification. Record the configured evaluation and missing-data policy.
3. An authorized operator recovers or removes the synthetic reference using the
   approved procedure, verifies the outcome and monitors alarm recovery. Record
   duplicates and processing results without exposing message contents.

The owner and operator must decide the authorized test window and retention and
recovery procedure before this exercise. These checks do not substitute for the
ingress persistence, acknowledgement and load acceptance owned by issue #292.

## Deployment inputs and boundaries

A future deployment root must supply an isolated environment identifier and queue
name, source and DLQ retention, visibility timeout, receive limit, tags, AWS
partition, region and account ID, and an existing SNS topic ARN. It must choose an
alarm period, evaluation count and missing-data policy. There are no production
values or provider configuration in this module. The module derives the DLQ name
and uses threshold 1, Maximum and greater-than-or-equal comparison. Its SNS ARN
validation matches the supplied partition, region and account. Provider-local
region and partition metadata are checked against the supplied values; both queues
use the same provider instance. The account ID is caller-asserted: the deployer
must verify it matches the provider and the topic exists. No account discovery is
performed. The metadata data sources use local provider metadata in the locked
provider version and are mocked in tests. See the locked provider sources for
[region](https://github.com/hashicorp/terraform-provider-aws/blob/v6.21.0/internal/service/meta/region_data_source.go)
and [partition](https://github.com/hashicorp/terraform-provider-aws/blob/v6.21.0/internal/service/meta/partition_data_source.go).

Effective resource tags combine module tags and provider `default_tags`; the
caller must ensure the total is at most 50 and all characters are allowed, since
the module validates only its caller-supplied tags.

Choose visibility for the processing duration and extend it when necessary.
Retention is finite: DLQ retention must exceed source retention, but standard
messages retain their original enqueue timestamp when moved. A message can expire
soon after transfer; the DLQ does not provide a fresh full retention period.
Reducing retention can delete existing messages. SQS standard delivery is
at-least-once and can be out of order, so consumers must make effects idempotent.

The module enables SSE-SQS and restricts DLQ redrive sources with `byQueue`. The
allow policy is created before the source redrive policy, but AWS defaults to
allowing all sources until the restriction is installed. Review that transient
window before deployment. These settings do not grant principal access or prove
existing permissions. A separate security review must establish IAM, transport,
resource policies and authorized operational access. The module creates no SNS
topic or subscription; owners must confirm human routing separately. Tags and
alarm metadata must not contain secrets, headers or message payloads.

A separate infrastructure follow-up must provide the deployment root, backend,
state bootstrap, locking, backup and recovery, environment isolation and CI
identity. Verify backend capabilities and access controls; workspaces alone are
not a security boundary. State and backend metadata may be sensitive. Never
commit state, credentials, backend metadata or `.terraform` directories.

## Alarm and response

The alarm observes `ApproximateNumberOfMessagesVisible` on the DLQ. Automatic
moves do not increment `NumberOfMessagesSent`. Counts are approximate and metrics
can be delayed or missing; a message consumed or expired between samples can be
missed. A defined alarm does not prove notification delivery. Missing-data policy
is an explicit operational choice: `breaching` may alert on inactivity,
`notBreaching` can hide absent telemetry, `ignore` retains the previous state,
and `missing` can yield insufficient data. The evaluation window must be shorter
than DLQ retention, but that alone does not guarantee detection before expiration.
DLQ oldest age starts at transfer, while source oldest age may hide poison messages.

CloudWatch invokes the configured SNS action on a transition into ALARM, not for
each arrival while the alarm remains in ALARM. Investigate and remediate or drain
the DLQ so the alarm can return to OK and alert on a later transition. SQS stops
publishing metrics after more than six hours of inactivity; metrics can take up to
15 minutes to resume after reactivation. Depending on the missing-data policy,
the alarm may change to OK or INSUFFICIENT_DATA without a notification: this
module defines no actions for those states. Monitor alarm state independently.
See the AWS documentation on [alarm actions](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Alarms.html)
and [SQS metric activity](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/monitoring-using-cloudwatch.html).

When an alarm fires, use the environment's approved operator directory to contact
the owner. Inspect alarm metadata, aggregate queue health and consumer failures.
Do not put bodies, headers or secret-bearing data in alerts, logs or tickets;
inspect messages only through the existing authorized process. Record safe
identifiers and actions. Check consumer health, deployment configuration, error
class and remaining retention time. Fix the cause and confirm duplicate protection
before recovery.

If messages are draining but reviews are delayed, check **Queue depth and
status** in the affected tenant's
[review operations dashboard](review-telemetry-dashboard.md) when available.
That panel counts admitted review runs. Use the SQS metrics above to assess
message backlog and dead-letter depth. A delivery can fail before admission
and never appear on the dashboard.

An authorized operator can start a supported SQS DLQ move task using existing
approved access, initially at bounded velocity. Monitor the task, source backlog,
DLQ depth, age and consumer outcomes. Stop or cancel the task if failures recur.
Verify healthy processing, eventual DLQ clearance and alarm resolution, while
accounting for approximate metrics and expiration. Redrive does not prove
exactly-once processing.

## Validation and rollback

Run `infra/terraform/webhook-queue-validation/check.sh` with Terraform 1.14.3 on
PATH. It copies the module into a disposable directory, uses fake credentials,
disables metadata discovery, initializes with `-backend=false` and a committed
provider lock, validates and runs mock-provider plan tests. Initialization may
download the signed provider from the registry; it is not offline unless a
previously verified mirror is configured. No real plan or AWS call is performed.
These checks establish source wiring only, not service behavior or alert delivery.

Both queues use `prevent_destroy` to reject a plan that destroys or replaces a
configured queue. Changing the environment or queue name forces replacement;
intentional teardown or renaming requires a reviewed source change and separate
authorization for data destruction. This guard only works while the resource
configuration remains present: removing a resource or module call removes the
guard, and Terraform may plan destruction. Review every plan and protect state.
See the [Terraform lifecycle reference](https://developer.hashicorp.com/terraform/language/meta-arguments/lifecycle#prevent_destroy).

For rollback, stop consumers or revert application changes as appropriate while
preserving queues and Terraform state. Do not destroy queues, remove retained
messages or reduce retention as routine rollback. Coordinate and separately
authorize any destructive data action.
