# Model-use grant schema prerequisite

Migration 0045 introduces exact model-version grants keyed by tenant, actor type and actor ID. Each grant references the same tenant's model registry version and a stable actor lock row. No grants, database privileges or production roles are provisioned.

Lock and grant identities cannot be changed, deleted or truncated. Expiry and nullable revocation timestamps are finite and representable in years 1 through 9999. Both tables enforce tenant context through FORCE RLS and restrictive plus permissive tenant policies. Actor authorization remains the trusted caller's responsibility; tenant RLS alone does not establish actor permission.

The migration owner must execute the entire inverse in one transaction. It locks both tables, inspects all tenants with FORCE temporarily disabled and row security off, and refuses to discard any retained grant or actor-lock identity. A failed transaction must roll back, restoring FORCE RLS. Empty rollback removes both tables and guard functions.

This is a database prerequisite for #330, #287 and #328. Trusted audited grant mutations, shared-lock catalog decisions, expiry and revocation races, safe bounded DTOs, verified HTTP identity and session/RBAC composition remain required. This migration does not register a route or enable model access. Original Spec v1.2 section 9 remains unrecovered.
