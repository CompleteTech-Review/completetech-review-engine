import { AgentManifestV1Schema, ModelVoteSchema, type ModelVote } from '@ctr/core';
import { canonicalManifest } from './agent-manifest-canonical.js';
import type { AgentManifestLoader } from './agent-manifest-binding.js';
import type { TenantQueries } from './tenant-database.js';

export class DecisionVoteReadError extends Error {
  constructor(readonly reason: 'invalid_input' | 'binding_mismatch' | 'too_many') {
    super(`Decision vote read ${reason}`);
    this.name = 'DecisionVoteReadError';
  }
}

/** Inputs come from server authorization and a pinned catalog reference, never request claims. */
export interface DecisionVoteBinding {
  readonly tenantId: string;
  readonly runId: string;
  readonly runAgentId: string;
  readonly headSha: string;
  readonly manifestKey: string;
  readonly manifestVersion: string;
}
export interface DecisionVote {
  readonly vote: ModelVote;
  readonly provenance: {
    readonly id: string;
    readonly tenantId: string;
    readonly runId: string;
    readonly runAgentId: string;
    readonly agentManifestId: string;
    readonly modelInvocationId: string | null;
    readonly idempotencyKey: string;
    readonly details: unknown;
    readonly createdAt: Date;
  };
}

/** Read one authorized specialist's votes in a checked tenant transaction. A caller
 * must separately be granted the narrow reads and must abort on error. This does not
 * authorize a caller, populate votes, or establish mandatory-tool completeness. */
export async function readDecisionVotes(
  q: TenantQueries,
  registry: AgentManifestLoader,
  input: DecisionVoteBinding,
): Promise<readonly DecisionVote[]> {
  let b: DecisionVoteBinding;
  try {
    b = canonicalManifest(input).snapshot as DecisionVoteBinding;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    if (
      Object.keys(b).sort().join(',') !==
        'headSha,manifestKey,manifestVersion,runAgentId,runId,tenantId' ||
      ![b.tenantId, b.runId, b.runAgentId].every((x) => typeof x === 'string' && uuid.test(x)) ||
      typeof b.headSha !== 'string' ||
      !/^[0-9a-f]{40}$/.test(b.headSha) ||
      typeof b.manifestKey !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{1,63}$/.test(b.manifestKey) ||
      typeof b.manifestVersion !== 'string' ||
      !/^\d+\.\d+\.\d+$/.test(b.manifestVersion) ||
      b.manifestVersion.length > 64
    )
      throw new Error('invalid');
  } catch {
    throw new DecisionVoteReadError('invalid_input');
  }
  const loaded = await registry.load({ key: b.manifestKey, version: b.manifestVersion });
  let manifestId: string;
  try {
    const manifest = loaded && { ...loaded };
    if (!manifest) throw new Error('missing');
    const encoded = canonicalManifest(manifest.document);
    const doc = AgentManifestV1Schema.parse(encoded.snapshot);
    if (
      canonicalManifest(doc).canonical !== encoded.canonical ||
      encoded.checksum !== manifest.checksum ||
      doc.key !== b.manifestKey ||
      doc.version !== b.manifestVersion ||
      doc.name !== manifest.name ||
      manifest.key !== b.manifestKey ||
      manifest.version !== b.manifestVersion ||
      typeof manifest.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(manifest.id)
    )
      throw new Error('invalid');
    manifestId = manifest.id;
  } catch {
    throw new DecisionVoteReadError('binding_mismatch');
  }
  // One SQL statement observes the binding, head and votes in the same snapshot.
  // The left join distinguishes an authorized empty vote set from a missing binding.
  const result = await q.query(
    `SELECT v.id, v.finding_id, v.model_invocation_id, v.idempotency_key, v.vote,
       v.severity, v.evidence_level, v.confidence, v.rationale, v.details, v.created_at
     FROM review_run_agents a
     JOIN review_runs r ON r.id=a.review_run_id AND r.tenant_id=a.tenant_id
     LEFT JOIN finding_votes v ON v.tenant_id=a.tenant_id AND v.review_run_id=a.review_run_id
       AND v.review_run_agent_id=a.id AND v.agent_manifest_id=a.agent_manifest_id
     WHERE a.tenant_id=$1 AND a.review_run_id=$2 AND a.id=$3 AND a.agent_manifest_id=$4
       AND a.stage='specialist' AND r.head_sha=$5
     ORDER BY v.id LIMIT 1001`,
    [b.tenantId, b.runId, b.runAgentId, manifestId, b.headSha],
  );
  if (!result.rows.length) throw new DecisionVoteReadError('binding_mismatch');
  if (result.rows.length > 1000) throw new DecisionVoteReadError('too_many');
  if (result.rows[0]!['id'] === null) return [];
  return result.rows.map((row) => ({
    vote: ModelVoteSchema.parse({
      agentId: b.manifestKey,
      findingId: row['finding_id'],
      vote: row['vote'],
      severity: row['severity'],
      evidenceLevel: row['evidence_level'],
      confidence: row['confidence'],
      rationale: row['rationale'],
    }),
    provenance: {
      id: row['id'],
      tenantId: b.tenantId,
      runId: b.runId,
      runAgentId: b.runAgentId,
      agentManifestId: manifestId,
      modelInvocationId: row['model_invocation_id'],
      idempotencyKey: row['idempotency_key'],
      details: row['details'],
      createdAt: row['created_at'],
    },
  }));
}
