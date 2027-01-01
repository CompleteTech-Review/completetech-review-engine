import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  prepareRepositoryPolicyEdit,
  RepositoryPolicySchema,
  resolveRepositoryPolicyOverride,
  type PolicyDocument,
  type PolicyLayer,
  type RepositoryPolicy,
  type RepositoryPolicyOverrideConflict,
} from '@ctr/core';
import { writeChangeAudit, type ChangeAuditEvent, type TenantDatabase } from '@ctr/db';

type Choice = 'pull-request' | 'server-override';
type Override = Pick<RepositoryPolicy, 'agents' | 'thresholds'>;
const overrideSchema = RepositoryPolicySchema.pick({ agents: true, thresholds: true });

export interface PolicyEditRequest {
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly expectedBaseSha: string;
  readonly expectedOverrideRevision: string | null;
  readonly choice: unknown;
  /** A complete file for a PR, or only additive agents and thresholds for an override. */
  readonly configuration: unknown;
}

/** Server-owned snapshot bound to one authenticated actor, repository and logical request. */
export interface PolicyEditAuthority {
  readonly verified: true;
  readonly actor: ChangeAuditEvent['actor'];
  readonly tenantId: string;
  readonly repositoryId: string;
  /** Stable server-issued UUID, also used as the audit event ID. */
  readonly requestId: string;
  readonly permissions: Readonly<Record<Choice, boolean>>;
  readonly allowedChoices: readonly Choice[];
  readonly baseSha: string;
  readonly overrideRevision: string | null;
  readonly currentFile: unknown;
  readonly inheritedLayers: readonly PolicyLayer[];
}

type Proposal =
  | {
      choice: 'pull-request';
      path: '.github/multi-agent-review.yml';
      configuration: RepositoryPolicy;
    }
  | {
      choice: 'server-override';
      override: Override;
      values: PolicyDocument;
      conflicts: RepositoryPolicyOverrideConflict[];
    };

export type PolicyEditResult =
  | { status: 'denied' | 'stale' | 'invalid' | 'unavailable' }
  | {
      status: 'prepared';
      tenantId: string;
      repositoryId: string;
      baseSha: string;
      overrideRevision: string | null;
      requestId: string;
      proposal: Proposal;
    };

// Project only strict changes from the resolver's effective values. Equal settings must
// not become new constraints if a future base file changes.
function tightenings(base: PolicyDocument, effective: PolicyDocument): Override {
  const agents = effective.mandatoryAgents.filter((agent) => !base.mandatoryAgents.includes(agent));
  const thresholds = Object.fromEntries(
    Object.entries(effective).filter(([field, value]) => {
      if (field === 'mandatoryAgents') return false;
      if (field === 'allowedProviders') {
        const allowed = effective.allowedProviders;
        return (
          allowed !== null &&
          (base.allowedProviders === null ||
            base.allowedProviders.some((provider) => !allowed.includes(provider)))
        );
      }
      return value !== base[field as keyof PolicyDocument];
    }),
  );
  return overrideSchema.parse({
    ...(agents.length ? { agents } : {}),
    ...(Object.keys(thresholds).length ? { thresholds } : {}),
  });
}

function prepare(choice: Choice, configuration: unknown, authority: PolicyEditAuthority) {
  const { allowedChoices, baseSha, inheritedLayers, currentFile, requestId, overrideRevision } =
    authority;
  // An override is a partial layer. Validate the current file as the complete policy
  // so inherited relaxations in the attempted layer can be reported field by field.
  const file = prepareRepositoryPolicyEdit(
    choice,
    allowedChoices,
    choice === 'pull-request' ? configuration : currentFile,
    baseSha,
    inheritedLayers,
  );
  const attempt = choice === 'server-override' ? overrideSchema.parse(configuration) : undefined;
  let proposal: Proposal;
  if (attempt) {
    const { values, conflicts } = resolveRepositoryPolicyOverride(
      file.configuration,
      baseSha,
      inheritedLayers,
      attempt,
      requestId,
    );
    proposal = {
      choice: 'server-override',
      override: tightenings(file.policy.values, values),
      values,
      conflicts,
    };
  } else {
    proposal = {
      choice: 'pull-request',
      path: '.github/multi-agent-review.yml',
      configuration: file.configuration,
    };
  }
  // Schema-parsed objects have fixed key order. Bind rejected fields and instruction-only
  // edits too, without copying any free text into audit details.
  const digest = createHash('sha256')
    .update(JSON.stringify([file.configuration, file.policy, overrideRevision, attempt]))
    .digest('hex');
  return {
    proposal,
    details: {
      choice,
      conflict_count: proposal.choice === 'server-override' ? proposal.conflicts.length : 0,
      proposal_sha256: digest,
    },
  };
}

/** The resolver must independently read current trusted state on each invocation. */
export async function handoffPolicyEdit(
  input: PolicyEditRequest,
  {
    resolve,
    database,
  }: {
    resolve: () => Promise<PolicyEditAuthority | null>;
    database: TenantDatabase;
  },
): Promise<PolicyEditResult> {
  try {
    const request = structuredClone(input);
    const { choice } = request;
    if (choice !== 'pull-request' && choice !== 'server-override') return { status: 'denied' };
    const authority = structuredClone(await resolve());
    if (!authority || authority.verified !== true) return { status: 'denied' };
    const { tenantId, repositoryId, actor, baseSha, overrideRevision, requestId } = authority;
    if (
      tenantId !== request.tenantId ||
      repositoryId !== request.repositoryId ||
      authority.permissions?.[choice] !== true ||
      !Array.isArray(authority.allowedChoices) ||
      !authority.allowedChoices.includes(choice)
    )
      return { status: 'denied' };
    if (
      typeof baseSha !== 'string' ||
      !/^[a-f0-9]{40}$/.test(baseSha) ||
      (overrideRevision !== null &&
        (typeof overrideRevision !== 'string' ||
          !overrideRevision.trim() ||
          overrideRevision.length > 256)) ||
      !Array.isArray(authority.inheritedLayers) ||
      authority.inheritedLayers.some(
        (layer) => layer.scope !== 'platform' && layer.scope !== 'organization',
      )
    )
      return { status: 'invalid' };
    if (
      baseSha !== request.expectedBaseSha ||
      overrideRevision !== request.expectedOverrideRevision
    )
      return { status: 'stale' };

    let prepared;
    try {
      prepared = prepare(choice, request.configuration, authority);
    } catch {
      return { status: 'invalid' };
    }
    // The writer validates the actor, tenant, resource and request UUID before checkout.
    await writeChangeAudit(database, {
      id: requestId,
      requestId,
      tenantId,
      actor,
      category: choice === 'pull-request' ? 'configuration' : 'override',
      operation: 'policy_edit_prepared',
      scope: 'repository',
      resource: { type: 'repository', id: repositoryId },
      headSha: baseSha,
      details: prepared.details,
    });
    // A committed preparation can outlive its authority. Never release that proposal.
    const current = structuredClone(await resolve());
    if (!current || current.verified !== true) return { status: 'denied' };
    if (!isDeepStrictEqual(current, authority)) return { status: 'stale' };
    return {
      status: 'prepared',
      tenantId,
      repositoryId,
      requestId,
      baseSha,
      overrideRevision,
      proposal: prepared.proposal,
    };
  } catch {
    return { status: 'unavailable' };
  }
}
