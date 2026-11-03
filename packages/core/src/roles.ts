import { z } from 'zod';

/**
 * The seven §1 roles. `org_owner_admin` combines owner and admin, and
 * `contributor_reviewer` combines contributor and reviewer. Permission grants are
 * intentionally not encoded here: the deny-by-default authorization matrix is a
 * separate concern.
 */
export const ROLE_KEYS = [
  'platform_operator',
  'org_owner_admin',
  'billing_admin',
  'repo_admin',
  'contributor_reviewer',
  'plan_approver',
  'read_only_observer',
] as const;

export const RoleKeySchema = z.enum(ROLE_KEYS);
export type RoleKey = z.infer<typeof RoleKeySchema>;

export interface RoleDefinition {
  readonly key: RoleKey;
  readonly name: string;
  readonly description: string;
}

export const ROLE_CATALOG: readonly RoleDefinition[] = Object.freeze([
  {
    key: 'platform_operator',
    name: 'Platform operator',
    description: 'Operates the platform and manages tenant-wide settings.',
  },
  {
    key: 'org_owner_admin',
    name: 'Organization owner/admin',
    description: 'Owns the organization and administers its members, repositories and policy.',
  },
  {
    key: 'billing_admin',
    name: 'Billing admin',
    description: 'Manages billing accounts, plans and usage.',
  },
  {
    key: 'repo_admin',
    name: 'Repository admin',
    description: 'Administers a repository review configuration and its members.',
  },
  {
    key: 'contributor_reviewer',
    name: 'Contributor/reviewer',
    description: 'Contributes changes and runs or responds to reviews.',
  },
  {
    key: 'plan_approver',
    name: 'Plan approver',
    description: 'Approves a specific Tech Writer draft version.',
  },
  {
    key: 'read_only_observer',
    name: 'Read-only observer',
    description: 'Reads reviews, findings and audit history without mutating them.',
  },
]);

export const ROLE_BY_KEY: Readonly<Record<RoleKey, RoleDefinition>> = Object.freeze(
  Object.fromEntries(ROLE_CATALOG.map((role) => [role.key, role])) as Record<
    RoleKey,
    RoleDefinition
  >,
);
