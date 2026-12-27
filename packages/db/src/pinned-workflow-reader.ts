import { isDeepStrictEqual } from 'node:util';
import { WorkflowDocumentSchema, type WorkflowDocument } from '@ctr/core';
import type { TenantDatabase } from './tenant-database.js';

export interface PinnedWorkflowSelection {
  /** Established by server-side authorization and persisted with the run. */
  tenantId: string;
  versionId: string;
  templateKey: string;
  expectedDigest: string;
}

export interface PinnedWorkflow {
  versionId: string;
  contentDigest: string;
  document: WorkflowDocument;
}

/** The caller must authenticate the tenant and supply the trusted, previously verified pin. */
export async function readPinnedWorkflow(
  database: TenantDatabase,
  selection: PinnedWorkflowSelection,
): Promise<PinnedWorkflow> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(selection.versionId) ||
    !/^[0-9a-f]{64}$/.test(selection.expectedDigest) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(selection.templateKey) ||
    selection.templateKey.length > 63
  )
    throw new Error('Invalid workflow pin');

  return database.transaction(selection.tenantId, async (tx) => {
    // A single statement gives the version and its stages the same MVCC snapshot.
    const result = await tx.query<{
      document: unknown;
      version: number;
      content_hash: string;
      stages: { stage_key: string; node_type: string; ordinal: number; config: unknown }[];
    }>(
      `SELECT v.document, v.version, v.content_hash,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('stage_key', s.stage_key,
          'node_type', s.node_type, 'ordinal', s.ordinal, 'config', s.config) ORDER BY s.ordinal)
          FROM workflow_stages s WHERE s.tenant_id=v.tenant_id AND s.workflow_version_id=v.id), '[]'::jsonb) AS stages
       FROM workflow_versions v
       JOIN workflow_templates t ON t.id=v.template_id AND t.tenant_id=v.tenant_id
       WHERE v.tenant_id=$1 AND v.id=$2 AND t.slug=$3`,
      [selection.tenantId, selection.versionId, selection.templateKey],
    );
    const row = result.rows[0];
    if (!row || row.content_hash !== selection.expectedDigest)
      throw new Error('Workflow pin mismatch');
    const document = WorkflowDocumentSchema.parse(row.document);
    if (document.key !== selection.templateKey || document.version !== row.version)
      throw new Error('Workflow identity mismatch');
    const expected = document.nodes.map((node, index) => ({
      stage_key: node.id,
      node_type: node.type,
      ordinal: index + 1,
      config: node.config,
    }));
    if (!isDeepStrictEqual(row.stages, expected)) throw new Error('Workflow stages mismatch');
    return { versionId: selection.versionId, contentDigest: row.content_hash, document };
  });
}
