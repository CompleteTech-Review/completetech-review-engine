# 0009 — Temporal deployment: Temporal Cloud

- **Status:** Accepted
- **Date:** 2026-11-11
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #437

## Context

A durable-execution engine runs every review workflow (`CTR-REQ-045`, traced to
`CTR-E13-F01-T01`). It is required by the M2 exit gate. The worker topology
(`CTR-E13-F01-T02`) cannot be fixed until the deployment model is chosen. The
local stack in [docker-compose.yml](../../docker-compose.yml) runs a single
`temporalio/auto-setup` container. That is for development only and is not a
production design.

On 2026-11-11 the owner selected option A from the prepared options brief, "AWS +
Terraform + Temporal Cloud", and approved proceeding with the design. The owner's
reply is recorded in the #437 issue comment dated 2026-11-11. This ADR records the
Temporal part of that selection. The hosting part is in
[0008](0008-hosting-platform-and-iac.md).

Temporal Cloud namespace regions, data-processing terms and the workload estimate
were not supplied. They stay open under [Deployment prerequisites](#deployment-prerequisites).

## Decision drivers

- Less self-operated orchestration: no team-run Temporal server, persistence or
  visibility store to upgrade, back up or recover.
- A cost model that can be checked against a workload estimate, without assuming
  either option is cheaper.
- Customer and workflow data stays in regions the owner permits, with the residency
  and support-access questions answered in writing.
- A named fallback that is evaluated, not assumed to be a drop-in replacement.

## Options considered

| Option                                                                                                      | Benefits                                                                                                                                           | Costs and risks                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Temporal Cloud, one namespace per agreed environment; workers on ECS Fargate** (selected by the owner) | The vendor operates the Temporal service; the team keeps the existing Temporal SDK; vendor documents a 99.99% per-namespace availability objective | Vendor contract and data-processing review; consumption-based cost that needs a quote; data location and support access need written confirmation                                                                   |
| B. Self-hosted Temporal Server on ECS, with RDS PostgreSQL persistence                                      | Direct control; one infrastructure boundary                                                                                                        | The team owns upgrades, schema migrations, backups, restore drills, visibility, security and monitoring; AWS compute and database costs replace Temporal Cloud charges, with no presumed saving                     |
| C. DBOS TypeScript (PostgreSQL-backed library), as a contingency candidate only                             | No separate orchestration server; PostgreSQL is the only infrastructure                                                                            | Not a drop-in replacement; workflow semantics, recovery and tooling differ; existing histories do not migrate; production recovery needs Conductor (recommended) or manual coordination; licence not evaluated here |

## Decision

Run the Temporal engine as **Temporal Cloud**, with one namespace per agreed
environment, and run application workers on ECS Fargate connected to those
namespaces over an approved secure network path and authentication method.

**Accepted scope:** the choice of Temporal Cloud and the responsibility split below.
**Not accepted by this ADR:** any namespace region, namespace creation, data-processing
terms, pricing, or worker authentication method. Each of those needs owner input
or a later ADR.

Rules:

1. **Namespace region.** The namespace region is an owner-set parameter. No
   namespace is created until the owner sets it and the residency questions below
   have written answers. Temporal recommends a region near the workers.
2. **Environments.** Development, staging and production each have their own
   namespace. Development never uses a production namespace.
3. **Worker credentials.** Namespace credentials are stored as Secrets Manager
   references and delivered by one of the mechanisms in
   [0008](0008-hosting-platform-and-iac.md) rule 3. The rotation procedure must say
   which mechanism is used. This ADR does not choose the authentication method.
   Temporal Cloud documents two: API keys, which are bearer tokens and which the vendor
   recommends for most cases, and mTLS client certificates issued by the team's CA. The
   choice, and how any rotation overlaps, is recorded before the first worker connects.
4. **Payload encryption.** The team decides whether to encrypt workflow payloads
   with its own key before any customer data enters a workflow. The options are the
   Data Converter running on workers, or Temporal Proxy with the team's KMS.
5. **Task queues.** Temporal task queues are separate from the SQS ingress queue in
   [0008](0008-hosting-platform-and-iac.md).
6. **Self-hosting.** Option B is not built. Moving to it later needs a superseding ADR.
7. **Fallback.** Option C is an evaluated contingency, not automatic failover. Any
   move to it needs an owner-accepted amending ADR, a workflow-history migration plan
   and a cutover plan. Do not run both engines against the same workflow history.

### Responsibility split

| Area                                                  | Temporal Cloud (option A)                                      | CompleteTech Review                                    |
| ----------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------ |
| Operating the Temporal service and its persistence    | Vendor                                                         | Monitors and escalates; holds the contract             |
| Namespace retention and isolation settings            | Vendor provides the controls                                   | Chooses the values, per environment                    |
| Workers on ECS Fargate, workflow code and determinism | Not applicable                                                 | Team; the workflow determinism rules apply to all code |
| Worker credentials and their rotation                 | Not applicable                                                 | Team, through Secrets Manager                          |
| Payload encryption                                    | Runs in the team's environment when the Data Converter is used | Team decides before customer data is present           |
| Incident response and on-call for workflow outages    | Shared                                                         | Team; a named operations owner is still required       |
| Worker and SDK metrics                                | Not applicable                                                 | Team                                                   |

## Consequences

- **Positive:** The team does not operate a Temporal server, its persistence, or its
  visibility store. Namespaces are separate per environment. The vendor's availability
  objective and encryption controls are documented.
- **Negative:** Consumption-based cost and data-transfer cost vary with workload and
  have to be quoted. Data location and support access depend on vendor answers that
  are not yet in writing. The team depends on an external service contract.
- **Follow-ups:**
  - `CTR-E13-F01-T02`: namespace layout and worker topology (orchestrator, agents, publisher queues), using the region once set.
  - `CTR-E13-F01-T03`: the Postgres-backed fallback spike. Its result is the input to any amending ADR for option C. It must evaluate Conductor (recommended for production; outbound websocket; cross-executor recovery and high availability) against manual coordination, along with semantics, licence and cutover.
  - Obtain a written answer from Temporal on whether support staff can view customer workflow data, and where backups and metadata are stored.
  - Get a quote for the expected workload and record it here.
  - Review the vendor data-processing terms for the selected jurisdiction.
- **Reversibility:** Once production workflows run, moving to another engine means
  migrating histories and running workflows, which is not a configuration change.
  Decide before production workflows exist. Changing this decision requires a
  superseding ADR.

### Cost model

Temporal Cloud bills consumption in **Actions**. The vendor lists Action categories
(Workflow, Activity, Timer, Signal, Query, Update, Schedule, Nexus), and export,
fairness and capacity are also billed as Actions. Action metrics can differ from
metered counts by up to 5%. The Actions page does not list storage prices, rate tiers
or numeric prices, so this ADR states no price. A current quote, based on a workload
estimate, is required before any spend decision.

Self-hosting replaces the Temporal Cloud charges with AWS compute, database, storage,
backup and networking costs, plus the operations labour in the responsibility table.
No comparative saving is presumed.

### Data residency and security

- **Regions.** Temporal Cloud lists 14 AWS regions and 6 GCP regions. Namespaces are
  created in a chosen region. The regions page does not say where namespace data is
  stored beyond that region, and it lists replication options that differ by region.
  Jakarta does not support High Availability. New GCP namespace provisioning was
  temporarily restricted in Iowa and Frankfurt at the time of reading.
- **Not the same as compliance.** Choosing an AWS region for Temporal Cloud does not by
  itself establish compliance with any residency rule. That must come from the vendor
  terms.
- **Encryption.** The vendor states TLS 1.2 or higher in transit and AES-256-GCM at
  rest. These are vendor statements, not verified by this ADR.
- **Compliance claims.** The vendor states SOC 2 Type 2 and GDPR and HIPAA compliance.
  This ADR does not verify them. Audit reports must be requested from the vendor.
- **Support access.** The vendor restricts production access and logs it. The security
  page does not say whether support staff can view customer workflow data. That answer
  is open and must be obtained in writing before customer data is used.

### Availability

Temporal Cloud states a **99.99%** service availability objective for every namespace,
whether or not High Availability is enabled. Namespaces with High Availability and
automatic failover have a higher contractual SLA, and the vendor states RTO under 20
minutes and RPO under 1 minute for them, for the outage types their replication
covers. The same SLO page sets a 99.5% target for Visibility read requests over a rolling
30-day window. The vendor calls it a service level objective rather than a contractual
commitment, and Visibility API requests are not covered by the SLA. The SLA percentages
are on the vendor's SLA page, which was not read for this ADR. The owner's availability
target is not set.

### Self-hosted operating load (for option B)

Recorded to make the responsibility trade-off concrete. From the vendor's
self-hosted documentation, an operator performs sequential server and schema
upgrades, manages namespaces and retention, configures TLS or mTLS and authentication,
collects service and SDK metrics, and chooses persistence and visibility stores. The
persistence page lists Cassandra, MySQL and PostgreSQL as supported persistence
stores, with SQLite for development and testing only. Advanced visibility can use
Elasticsearch, OpenSearch, PostgreSQL, MySQL or SQLite.

### Fallback candidate (option C)

DBOS TypeScript is a PostgreSQL-backed durable-workflow library. The vendor documents
it as a library with no separate orchestration server. Every server connects to the
same PostgreSQL system database, which stores checkpoints. Recovery restarts
interrupted workflows and skips completed steps. That requires deterministic workflow
functions, with database, network, randomness and clock access inside steps, and
idempotent steps. The library runs without Conductor: the vendor states that there is no separate orchestration server and no infrastructure required besides Postgres, and that an application keeps operating normally if its Conductor connection is interrupted.
The vendor's capacity estimate is about 1,000 workflow or step operations per second
per PostgreSQL vCPU, and it is an estimate.

The vendor strongly recommends connecting production applications to Conductor, which
is a vendor control plane. Each application server opens an outbound secure websocket
connection to Conductor. Conductor detects interrupted durable workflows and recovers
them on another healthy executor. The vendor states that coordination is required in a
distributed deployment, either automatically through Conductor or manually. Without
Conductor, that coordination is manual. A production use of option C therefore needs
either Conductor or a written manual recovery procedure, and the spike must evaluate both.

Caveats: this is a contingency candidate, not a drop-in Temporal failover. Existing
histories and running workflows do not migrate. Semantics, versioning, tooling and
licence all need evaluation in the spike before any amending ADR.

## Deployment prerequisites

These are not set. Each blocks deployment, not the choice above.

| Parameter                                                                                             | Status                                       |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Namespace region for each environment, and written residency answers                                  | Not set; owner input required                |
| Written answer on support access to customer workflow data                                            | Not obtained                                 |
| Data-processing terms and contract for Temporal Cloud                                                 | Not reviewed                                 |
| Workload estimate and quote, against the spending ceiling in [0008](0008-hosting-platform-and-iac.md) | Not set; owner input required                |
| Worker authentication method                                                                          | Not chosen; API key or mTLS, both documented |
| Payload encryption decision                                                                           | Not decided                                  |

## Evidence

Primary sources, all read on 2026-11-11:

- Temporal Cloud actions and billing: <https://docs.temporal.io/evaluate/cloud/actions>.
  Action categories; examples of how Actions are counted; export, fairness and capacity
  billed as Actions; no numeric prices or storage pricing listed.
- Temporal Cloud regions: <https://docs.temporal.io/evaluate/cloud/regions>. The AWS and
  GCP region lists, the replication options, and the provisioning restrictions at
  the time of reading.
- Temporal Cloud security: <https://docs.temporal.io/evaluate/cloud/security>. TLS, AES-256-GCM,
  payload encryption options, authentication methods (API keys and mTLS), the compliance statements and the support-access
  statements.
- Temporal Cloud SLO: <https://docs.temporal.io/cloud/slo>. The 99.99% per-namespace objective,
  the High Availability RTO and RPO, and the 99.5% Visibility read objective outside the SLA.
- Self-hosted Temporal guide: <https://docs.temporal.io/self-hosted-guide>. The operator
  responsibilities listed above.
- Persistence: <https://docs.temporal.io/temporal-service/persistence>. Supported persistence
  stores and SQLite restriction.
- Advanced visibility: <https://docs.temporal.io/self-hosted-guide/visibility>. Supported
  visibility stores.
- DBOS architecture: <https://docs.dbos.dev/architecture>. Library model, PostgreSQL system
  database, determinism and idempotency requirements, and Conductor (production recommendation, recovery, outbound websocket, and the coordination statement).
- Repository: [docker-compose.yml](../../docker-compose.yml) runs `temporalio/auto-setup:1.29.7`
  for local development.

**Not verified here:** storage prices and quotes; the vendor SLA percentages; the
vendor's compliance attestations; data-processing terms; the DBOS licence; whether
Temporal support staff can view workflow data.

## Approval

| Date       | Actor                                                                | Action                                                                                                    |
| ---------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 2026-11-11 | Owner (reply recorded 2026-11-11; #437 comment at 2026-11-11T01:22Z) | Accepted: Temporal Cloud selected for the Temporal deployment model; namespace region and terms left open |
