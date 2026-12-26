import type { TenantDatabase } from './tenant-database.js';

export interface PlannerScopeProjection {
  interview_id: string;
  summary: string;
  requirements: {
    key: string;
    description: string;
    source: string;
    status: 'decided' | 'proposed' | 'assumption';
  }[];
  recommendations: { key: string; specialist_id: string; body: string }[];
  verifier_checks: { key: string; verifier: string; result: string }[];
}

export interface PlannerScopeReadInput {
  tenantId: string;
  repositoryId: string;
  sessionId: string;
  version: number;
}

export interface RetainedPlannerScope {
  draftId: string;
  sessionId: string;
  version: number;
  contentHash: string;
  scope: PlannerScopeProjection;
}

/** All identifiers must be established by the caller's authorization boundary. */
export async function readPlannerScope(
  database: TenantDatabase,
  input: PlannerScopeReadInput,
): Promise<RetainedPlannerScope | null> {
  const { tenantId, repositoryId, sessionId, version } = input;
  return database.transaction(tenantId, async (tx) => {
    const result = await tx.query<{
      draft_id: string;
      session_id: string;
      version: number;
      content_hash: string;
      scope: PlannerScopeProjection;
    }>(
      `SELECT d.id AS draft_id, d.session_id, d.version, d.content_hash, d.document_json::jsonb AS scope
       FROM planner_sessions s
       JOIN planner_drafts d ON d.tenant_id=s.tenant_id AND d.session_id=s.id
       JOIN planner_scope_drafts scope ON scope.tenant_id=d.tenant_id AND scope.draft_id=d.id AND scope.session_id=d.session_id
       JOIN planner_scope_posts seal ON seal.tenant_id=scope.tenant_id AND seal.draft_id=scope.draft_id AND seal.kind='seal'
       WHERE s.tenant_id=$1 AND s.repository_id=$2 AND s.id=$3 AND d.version=$4`,
      [tenantId, repositoryId, sessionId, version],
    );
    const row = result.rows[0];
    return row
      ? {
          draftId: row.draft_id,
          sessionId: row.session_id,
          version: row.version,
          contentHash: row.content_hash,
          scope: row.scope,
        }
      : null;
  });
}
