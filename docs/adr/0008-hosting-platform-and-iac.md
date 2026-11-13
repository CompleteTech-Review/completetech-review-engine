# 0008 — Hosting platform and infrastructure-as-code

- **Status:** Accepted
- **Date:** 2026-11-11
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #268

## Context

Development and staging environments must come from code, and no secret may live
in code or in environment files (`CTR-E02-F03`, traced to `CTR-OPS-003`). Customer
code must run in a sandbox on a host pool separate from the application
(`CTR-E02-F03-T04`, with the sandbox runner in `CTR-E08-F01-T01`). Webhook ingress
needs a durable queue with at-least-once delivery and a dead-letter queue
(`CTR-E04-F01-T04`). The hosting platform and the infrastructure-as-code tool are
vendor selections that change cost and operations, so they require an ADR
([ADR README](README.md)).

On 2026-11-11 the owner selected option A from the prepared options brief, "AWS +
Terraform + Temporal Cloud", and approved proceeding with the design. The owner's
reply is recorded in the #268 and #437 issue comments dated 2026-11-11. This ADR
records the hosting and infrastructure-as-code part of that selection. The Temporal
part is recorded in [0009](0009-temporal-deployment.md).

The owner did not supply a region, a numeric spending ceiling, a workload or
availability target, or a named operations owner. Those values stay open and are
listed under [Deployment prerequisites](#deployment-prerequisites). They block
deployment, not this design choice.

The issues cite spec v1.2 sections §30.2 and §32. The spec text is not in this
repository, so those section references are unverified here, and this ADR does not
rely on their content.

## Decision drivers

- Dev and staging are reproducible from code and reviewable in pull requests.
- No secret value appears in code, environment files, or Terraform configuration.
- Customer-code execution is isolated on hardware separate from application
  services, with its own workload identity.
- Managed services are preferred for queue, object storage, database and secrets,
  so the team runs fewer self-operated components.
- Every capability claim is tied to current official documentation, not assumed.

## Options considered

| Option                                                                                                                                                  | Benefits                                                                                                                                                                                                    | Costs and risks                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. AWS + Terraform, ECS on Fargate, RDS for PostgreSQL, SQS, S3, Secrets Manager, plus a separate EC2 `.metal` sandbox pool** (selected by the owner) | Managed queue, storage, secrets and database; Fargate tasks each have their own isolation boundary and do not share the kernel; EC2 exposes KVM on `.metal` instance types (see the sandbox host rationale) | Account quotas, regional availability and bare-metal capacity are unverified for this account; the team operates the sandbox hosts, including patching and incident response; cost is unquantified |
| B. Other public clouds or IaC tools                                                                                                                     | Could fit a different existing relationship or pricing                                                                                                                                                      | Not evaluated in the prepared brief; this ADR makes no comparative claim about them                                                                                                                |
| C. Run customer code on Fargate instead of a separate host pool                                                                                         | Fewer compute types to operate                                                                                                                                                                              | The Fargate documentation reviewed describes AWS-managed platform revisions and does not describe host-level KVM access; Firecracker needs `/dev/kvm`, which this design gets from `.metal`        |

### Sandbox host rationale

The sandbox pool uses `.metal` instances deliberately. AWS recommends bare metal for
hardware virtualization that is performance-sensitive or latency-sensitive. The
Firecracker documentation says KVM on EC2 is available only on `.metal` instance
types, and states one exception: a Nitro Sandbox, which the AWS Nitro System isolates,
which needs no `/dev/kvm`, and which runs on virtualized instance types that support
AWS Nitro Enclaves. This design does not use Nitro Sandboxes. Nested virtualization
with KVM on the listed virtual instance families is also not selected. AWS lists
development tools as its example use cases for nested virtualization. Neither variant
has been evaluated for untrusted workloads here. Both are deferred to
`CTR-E02-F03-T04`.

## Decision

Host CompleteTech Review on AWS, define all infrastructure in Terraform, and run
web, API and workers on ECS Fargate, backed by RDS for PostgreSQL, an SQS standard
queue with a standard dead-letter queue, private S3 evidence buckets, and Secrets
Manager references. Run customer-code sandboxes on a separate pool of EC2 bare-metal
Linux hosts (`.metal`) using Firecracker with KVM and the jailer.

**Accepted scope:** the architecture direction above. **Not accepted by this ADR:**
any region, account structure, budget, capacity, availability target, operations
ownership, provisioning, or sandbox deployment. Each of those needs its own owner
input or a later ADR.

Rules:

1. **Environments.** Development, staging and production are isolated security
   boundaries. The account layout is decided in `CTR-E02-F03-T02`, not here.
2. **Infrastructure as code.** All AWS resources are declared in Terraform HCL with
   the AWS provider. Remote state is access-controlled, and no secret value is
   written to configuration. Before the first `apply`, the state-handling controls
   for sensitive values must be checked against the current Terraform state
   documentation, which this ADR did not verify.
3. **Secrets.** Secrets live in AWS Secrets Manager and are referenced by name. Each
   secret uses one of three delivery mechanisms, and its rotation procedure must say
   which one:
   - **(a) Task-definition injection** (the `secrets` parameter): the value is exposed
     as an environment variable, which the ECS guidance warns carries a leak risk. The
     design avoids it where possible. A changed value reaches the container only after
     a new task starts or the service is force-redeployed.
   - **(b) Start-time sidecar:** a sidecar writes the value to a task-scoped volume
     before the application container starts, so the value is read at task start.
     Fargate encrypts volume storage with a service-managed key.
   - **(c) SDK retrieval with the task role:** the application calls Secrets Manager
     itself. The application owns its refresh and caching policy, and a change is not
     bound to a task restart.
4. **Ingress queue.** Webhook ingress uses an SQS standard queue and a standard
   dead-letter queue, separate from Temporal task queues. Consumers are idempotent,
   because standard queues deliver at least once, may duplicate, and may reorder.
   The dead-letter queue must be in the same account and Region as its source.
5. **Object storage.** Evidence buckets are private. The account-level S3 Block
   Public Access settings are all enabled, which AWS recommends, and bucket policies
   are reviewed for public grants.
6. **Sandbox pool.** Sandbox hosts are separate from ECS and use their own workload
   identity. Each host runs Firecracker, which needs KVM through
   `/dev/kvm` and runs in production under the jailer with its most restrictive
   seccomp filter. The Firecracker host guidance recommends one Firecracker process
   per single-tenant workload. No application secret enters a guest, and guest
   network egress is restricted. Patching, bounded resources and escape testing must
   be in place before any untrusted code runs.
7. **Database.** RDS for PostgreSQL is the chosen database service for application
   data. [0007](0007-row-level-security.md) is Proposed and does not bind this
   deployment. Its requirements apply only if the owner accepts it (#925). If accepted,
   its pooling rule applies: "Pooling must be transaction-mode; a session-mode pool
   must `DISCARD ALL` before reuse." Its role and row-level-security requirements are
   not decided here.

## Consequences

- **Positive:** Managed queue, storage, secrets and database reduce self-operated
  components. The sandbox boundary is explicit and separate from the application.
- **Negative:** Two compute models must be operated, one of them bare metal. Bare-metal
  capacity, patching and on-call fall to the team. Cost cannot be estimated until
  workload and region are known.
- **Follow-ups:**
  - `CTR-E02-F03-T02`: provision dev and staging from Terraform after the parameters below are set.
  - `CTR-E02-F03-T03`: secrets as Secrets Manager references, with a check for secrets in code and env files.
  - `CTR-E02-F03-T04`: sandbox host pool, with a threat model (`CTR-E21-F02-T01`) and escape tests before untrusted execution.
  - `CTR-E04-F01-T04`: SQS standard queue and dead-letter queue, with idempotent consumers.
  - Choose the container image registry for ECS (Amazon ECR or the existing GHCR images in [container images](../operations/container-images.md)).
  - [0002](0002-managed-inference-providers.md) is still Proposed and assumes Amazon Bedrock for the open-weights path. Reconcile it when 0002 is decided.
  - [0007](0007-row-level-security.md) is still Proposed (#925). If the owner accepts it, confirm the RDS deployment meets its role and pooling rules.
- **Reversibility:** Terraform makes the infrastructure easier to rebuild, but it does
  not move data or sandbox trust. Changing cloud after data exists is a migration.
  Changing this decision requires a superseding ADR.

### Deployment prerequisites

These are not set. Each blocks deployment, not the design choice above.

| Parameter                                                                                    | Status                                       |
| -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Permitted regions for application data, backups, logs, support access and Temporal histories | Not set; owner input required                |
| Numeric spending ceiling                                                                     | Not set; owner input required                |
| Expected workload and availability target                                                    | Not set; owner input required                |
| Named operations owner for workers, sandbox hosts and incident response                      | Not set; owner input required                |
| Account quotas and bare-metal (`.metal`) capacity in the chosen Region                       | Not verified; needs the account and a Region |
| Data-processing terms with AWS and Temporal ([0009](0009-temporal-deployment.md))            | Not reviewed                                 |
| Sandbox isolation verification: escape tests, host patching process                          | Not performed                                |

## Evidence

Primary sources, all read on 2026-11-11:

- Terraform: <https://developer.hashicorp.com/terraform/intro>. It describes providers and
  the state file as the source of truth. It does not describe remote-state or
  secret-handling controls, so those are design rules here, not claims from this source.
- Amazon ECS on Fargate: <https://docs.aws.amazon.com/AmazonECS/latest/developerguide/AWS_Fargate.html>.
  Each task has its own isolation boundary, does not share the kernel with other tasks,
  and runs on AWS-managed platform revisions.
- Amazon ECS secrets: <https://docs.aws.amazon.com/AmazonECS/latest/developerguide/specifying-sensitive-data.html>.
  Secrets Manager injection, the environment-variable leak risk, and the need for a new task after a change.
- Amazon SQS standard queues: <https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues.html>.
  At-least-once delivery, possible duplicates, possible reordering.
- Amazon SQS dead-letter queues: <https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html>.
  Same account and Region as the source queue.
- S3 Block Public Access: <https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html>.
  The four settings, and the recommendation to enable all four.
- Firecracker getting started: <https://github.com/firecracker-microvm/firecracker/blob/main/docs/getting-started.md>.
  Requires `/dev/kvm`. EC2 supports KVM only on `.metal` instance types, with a stated
  exception: a Nitro Sandbox needs no `/dev/kvm` and is isolated by the Nitro System.
  Production runs under the jailer.
- Firecracker production host setup: <https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md>.
  Jailer cgroups and namespaces, the most restrictive seccomp filter, one process per single-tenant workload.
- EC2 nested virtualization: <https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html>.
  Nested virtualization runs on virtual, non-bare-metal instances. KVM and Hyper-V are
  the supported L1 hypervisors, on listed families such as M7i/M8i, C7i/C8i, R7i/R8i,
  X8i and I7i/I7ie. AWS recommends bare metal for performance-sensitive or
  latency-sensitive hardware virtualization.

**Not verified here:** the spec text (§30.2, §32); account quotas and Region
availability; bare-metal capacity; prices; compliance attestations; Terraform licence
terms. Each needs its own check before deployment.

## Approval

| Date       | Actor                                                                | Action                                                                                             |
| ---------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 2026-11-11 | Owner (reply recorded 2026-11-11; #268 comment at 2026-11-11T01:22Z) | Accepted: AWS, Terraform and the listed managed services selected; deployment parameters left open |
