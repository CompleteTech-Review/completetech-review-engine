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
  const { tenantId, versionId, templateKey, expectedDigest } = selection;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(versionId) ||
    !/^[0-9a-f]{64}$/.test(expectedDigest) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(templateKey) ||
    templateKey.length > 63
  )
    throw new Error('Invalid workflow pin');

  return database.transaction(tenantId, async (tx) => {
    // A single statement gives the version and its stages the same MVCC snapshot.
    const result = await tx.query<{
      document_text: string;
      version: number;
      content_hash: string;
      stages: {
        stage_key: string;
        node_type: string;
        ordinal: number;
        config: unknown;
        config_matches: boolean;
      }[];
    }>(
      `SELECT v.document::text AS document_text, v.version, v.content_hash,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('stage_key', s.stage_key,
          'node_type', s.node_type, 'ordinal', s.ordinal, 'config', s.config,
          'config_matches', (s.config = v.document->'nodes'->(s.ordinal - 1)->'config') IS TRUE) ORDER BY s.ordinal)
          FROM workflow_stages s WHERE s.tenant_id=v.tenant_id AND s.workflow_version_id=v.id), '[]'::jsonb) AS stages
       FROM workflow_versions v
       WHERE v.tenant_id=$1 AND v.id=$2`,
      [tenantId, versionId],
    );
    const row = result.rows[0];
    if (!row || row.content_hash !== expectedDigest) throw new Error('Workflow pin mismatch');
    const parsed: unknown = JSON.parse(row.document_text);
    const document = WorkflowDocumentSchema.parse(parsed);
    // Compare against the original JSONB numbers so JavaScript rounding cannot hide a fraction.
    const roundTrip = await tx.query<{ matches: boolean }>(
      'SELECT $1::jsonb = $2::jsonb AS matches',
      [row.document_text, JSON.stringify(parsed)],
    );
    if (!roundTrip.rows[0]?.matches) throw new Error('Workflow document numbers lose precision');
    if (document.key !== templateKey || document.version !== row.version)
      throw new Error('Workflow identity mismatch');
    const expected = document.nodes.map((node, index) => ({
      stage_key: node.id,
      node_type: node.type,
      ordinal: index + 1,
      config: node.config,
      config_matches: true,
    }));
    if (!isDeepStrictEqual(row.stages, expected)) throw new Error('Workflow stages mismatch');
    return { versionId: versionId, contentDigest: row.content_hash, document };
  });
}
