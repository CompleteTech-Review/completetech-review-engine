# Dev and staging environment substrate

<!-- ctr-key: CTR-E02-F03-T02 -->

The [environment substrate module](../../infra/terraform/modules/environment-substrate/)
provides Terraform source for the private AWS network, database, evidence bucket and
webhook queue used by development and staging. It follows
[ADR 0008](../adr/0008-hosting-platform-and-iac.md) and the Temporal Cloud choice in
[ADR 0009](../adr/0009-temporal-deployment.md).

This is a bounded source milestone for [issue #269](https://github.com/CompleteTech-Review/completetech-review-engine/issues/269),
traced to `CTR-OPS-003`. The validation configuration and tests do not provision an
environment. Issue #269 remains open until both environments are actually provisioned
from code and their plan and apply process runs in CI.

## Source boundary

The module composes private subnets, encrypted PostgreSQL 16 with an RDS-managed
master password in Secrets Manager, a private encrypted and versioned S3 bucket, and
the existing [webhook queue module](../../infra/terraform/modules/webhook-queue/).
It exposes resource references for later application composition. It does not read or
output a password, secret value, access token or database connection string.

Resource encryption in this module is an infrastructure control. It does not implement
or prove per-tenant envelope encryption, key rewrapping or the object authorization
contract required by #315 and #316. A storage reference is not permission to read every
tenant's objects. S3 uses the environment KMS key as its default encryption setting;
this milestone does not enforce that exact key on uploads that explicitly request
other encryption. Later upload authorization must establish and test any stronger
key-use requirement.

Applications, sandbox hosts, runtime IAM grants, database roles and migrations are
separate work. In particular, an RDS master secret is for controlled administration;
applications must use their separately provisioned least-privilege roles and the checked
sessions described in [tenant database access](../architecture/tenant-database.md).
The module does not deploy applications or demonstrate that their requests can reach
these resources.

The network has no internet gateway, NAT gateway or default internet route. A canonical
private VPC range produces two disjoint private subnets in caller-selected Availability
Zones. The workload security-group reference is reserved for later application
composition; PostgreSQL access is limited to that group. Private AWS service endpoints
support the declared service paths. External model-provider and Temporal Cloud traffic
still needs a separately reviewed connectivity design. Private placement alone does not
prove sandbox isolation or application authorization.

## Inputs and environment separation

Call the module separately for `dev` and `staging`, with separate state and explicit
caller parameters. Required deployment choices include the account and Region, a canonical private VPC
address range, an `availability_zone_allocations` map of exactly two distinct regional
Availability Zones to distinct integer subnet ordinals from 0 through 15, a globally
unique bucket name, database sizing and availability settings, alarm destination, and
ownership tags. For example, `{ "us-east-1a" = 0, "us-east-1b" = 1 }` derives two
separate ranges with `cidrsubnet(vpc_cidr, 4, ordinal)`. Record and preserve each retained
zone's ordinal when changing the other zone; choose an unused ordinal for the new zone,
including one not occupied by any existing subnet during transition. Changing the VPC
range or an existing zone's ordinal changes its CIDR and requires a separately reviewed
migration plan. Map ordering has no effect. Example values in
validation fixtures are test inputs; they are not an approved account layout, Region,
capacity plan or spending ceiling.

Before a real deployment, record the selected values and their rationale against #269.
Check non-overlapping address ranges, resource-name uniqueness, service availability and
quotas in the actual account and Region. Confirm the configured SNS alarm destination
has a tested delivery path and an accountable responder. Infrastructure declarations do
not establish on-call coverage.

Use an access-controlled remote backend with environment isolation and locking before
any live plan or apply. Review state access, encryption, retention, recovery and sensitive
value handling. Do not commit backend credentials, populated variable files, state or
saved live plans. The validation root is a test harness, not a production backend or an
authorization to apply its fixture configuration.

## Offline validation

The [validation root](../../infra/terraform/environment-substrate-validation/) pins
Terraform and the AWS provider. Its mocked-provider plans check the declared resource
graph and safety constraints without AWS credentials or resource creation. Run `infra/terraform/environment-substrate-validation/check.sh` with Terraform 1.14.3
on `PATH` to check formatting, initialize the locked provider and validate its schema
and mocked plans. The `Environment substrate` GitHub workflow runs the same command
without cloud credentials. It never runs a live plan or apply.

Here, offline means no AWS service or deployment calls. A clean runner still needs
network access to Terraform releases and the Terraform Registry/provider distribution
for tool acquisition and `terraform init`; a plugin cache does not guarantee registry
access is unnecessary. The script replaces user Terraform CLI configuration, so a
locally configured provider mirror is not inherited. This command is not an air-gapped
installation path. Local prerequisites are Terraform 1.14.3, Bash, Python 3 and standard
Unix copy/temp-directory tools; CI also uses curl, unzip and sha256sum to acquire and
verify Terraform. Configuration-only destroy guards are checked separately because
fresh mocked plans have no existing resources whose destruction would be planned.
The same command exercises removed, false, commented and misplaced guard counterfactuals,
and runs real mocked plans with narrowed or disabled transport-denial statements to
prove those regressions fail the intended policy assertion.

Mocked plans can detect incorrect wiring, missing declared protections and rejected
input cases. They cannot prove AWS account permissions, service quotas, actual network
reachability, encryption behavior, backup recovery, queue persistence, alarm delivery or
cost. A successful offline check must be reported as offline evidence, with the exact
commit and command, rather than as a cloud deployment.

## Remaining deployment prerequisites

The following work remains explicit and must not be inferred from a green source check:

- Approved account boundaries, permitted data and backup Regions, workload and
  availability targets, a numeric spending ceiling and a named operations owner.
- Usable AWS access with reviewed CI OIDC trust and least-privilege plan/apply roles;
  backend bootstrap and a protected, environment-specific apply process.
- Account-bootstrap ownership and verification that all four **account-level** S3
  Block Public Access settings are enabled, as required by ADR 0008 rule 5. This
  reusable environment module manages bucket-level protections only; it does not
  establish or replace the account-wide control. See the [AWS control description](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html).
- Current AWS account and regional quota checks, cost assessment and applicable
  data-processing terms.
- Temporal Cloud account and contract, namespace Regions and residency/support-access
  answers, worker authentication and rotation, and a payload-encryption decision.
- Separately provisioned application identities, private service connectivity, database
  roles/migrations, secret refresh, deployment promotion and operational verification.
- Actual dev and staging plan/apply evidence, resource inventory, negative access tests,
  backup/restore and cleanup evidence as applicable.

Temporal Cloud remains the selected workflow service. This module neither creates a
namespace nor substitutes a self-hosted Temporal service. The SQS webhook queue is
separate from Temporal task queues; its existence does not prove durable workflow
execution or any worker topology acceptance.

## Change and rollback

Before deployment, rollback is a source revert. After resources hold data, source removal
is not a decommission procedure. Review a new plan, preserve required backups and audit
evidence, and use a separately reviewed migration or decommission change. Do not disable
resource protections merely to obtain a green apply or destroy. Changes to storage,
networking, keys or database settings need runtime validation in the target environment
before dependent applications are promoted.
