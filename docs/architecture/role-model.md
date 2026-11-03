# Role model

The §1 role model is stored per tenant in `roles` and granted to members through
`member_roles`. New tenants receive the seven canonical roles automatically, and every
grant or revocation is recorded in the append-only `audit_events` table.

## Canonical roles

| Key                    | Name                     | Intended scope                                                      |
| ---------------------- | ------------------------ | ------------------------------------------------------------------- |
| `platform_operator`    | Platform operator        | Operates the platform and tenant-wide settings                      |
| `org_owner_admin`      | Organization owner/admin | Owns the organization; administers members, repositories and policy |
| `billing_admin`        | Billing admin            | Billing accounts, plans and usage                                   |
| `repo_admin`           | Repository admin         | Repository review configuration and members                         |
| `contributor_reviewer` | Contributor/reviewer     | Contributes changes and runs or responds to reviews                 |
| `plan_approver`        | Plan approver            | Approves a specific Tech Writer draft version                       |
| `read_only_observer`   | Read-only observer       | Reads reviews, findings and audit history                           |

`owner`, `admin` and `member` remain valid keys so existing grants keep resolving. New
work should use the canonical keys. The permission matrix is intentionally empty in
this migration; the deny-by-default authorization middleware owns the action-to-role
mapping.

## Seeding

`0020_role_model.sql` backfills the seven roles for existing tenants and installs an
`AFTER INSERT` trigger on `tenants` so every new tenant receives them. Both paths use
`ON CONFLICT (tenant_id, key) DO NOTHING`, so a tenant that already has a canonical role
is not disturbed.

## Audit trail

An `AFTER INSERT OR DELETE` trigger on `member_roles` writes one `audit_events` row per
change:

- `member.role.granted`
- `member.role.revoked`

The row records the tenant, member id, `role_id` and `role_key` in `details`. The actor
defaults to `system` / the current database user. A transaction can attribute the change
to an application actor with:

```sql
SET LOCAL ctr.actor_type = 'user';
SET LOCAL ctr.actor_id = 'github:123456';
```

The trigger is skipped when the tenant row is already gone (a tenant deletion cascade).
`audit_events` is append-only and its tenant foreign key is `ON DELETE RESTRICT`, so a
tenant with role history cannot be hard-deleted until the retention/purge path runs.

`member_roles.role_key` is denormalized from the role at grant time. `UPDATE` and
`TRUNCATE` on `member_roles` are rejected; revoke by deleting the grant. `roles.key` and
`roles.tenant_id` are immutable. This keeps the audit key truthful even if the role
definition is later deleted.

## Boundaries

This migration does not authorize actions. It records the role vocabulary and the grant
history that the authorization middleware and the audit views consume. Authorization is
deny-by-default and is implemented separately.
