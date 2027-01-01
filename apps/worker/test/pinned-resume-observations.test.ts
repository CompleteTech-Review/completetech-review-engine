import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection, TenantDatabase, TenantQueries } from '@ctr/db';
import {
  resumePinnedWorkflowNodeWithObservation,
  type PinnedNodeCompletionSnapshot,
} from '../src/resume-pinned-node.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const VERSION_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VERSION_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DIGEST_1 = '1'.repeat(64);
const DIGEST_2 = '2'.repeat(64);
const RUN = 'resume-observation-run';
const EVENT = { type: 'pull_request' as const, admitted: true as const };
const fastV1 = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const fastV2 = WorkflowDocumentSchema.parse({
  ...fastV1,
  version: 2,
  nodes: fastV1.nodes.map((node) =>
    node.id === 'route' && node.type === 'routing'
      ? { ...node, config: { preset: 'newer-template-revision' } }
      : node,
  ),
});

interface StoredVersion {
  tenantId: string;
  versionId: string;
  contentDigest: string;
  document: WorkflowDocument;
}

function localReaderDouble(initial: StoredVersion[], afterRead?: () => void) {
  const store = new Map(initial.map((item) => [`${item.tenantId}:${item.versionId}`, item]));
  const database: TenantDatabase = {
    async transaction<T>(tenantId: string, operation: (queries: TenantQueries) => Promise<T>) {
      const queries: TenantQueries = {
        async query(sql: string, values: unknown[] = []) {
          if (sql.includes('FROM workflow_versions v')) {
            const [requestedTenant, requestedVersion] = values;
            const row = store.get(`${String(requestedTenant)}:${String(requestedVersion)}`);
            afterRead?.();
            if (!row) return { rows: [], command: 'SELECT', rowCount: 0, oid: 0, fields: [] };
            return {
              rows: [
                {
                  document_text: JSON.stringify(row.document),
                  version: row.document.version,
                  content_hash: row.contentDigest,
                  stages: row.document.nodes.map((node, index) => ({
                    stage_key: node.id,
                    node_type: node.type,
                    ordinal: index + 1,
                    config: node.config,
                    config_matches: true,
                  })),
                } as never,
              ],
              command: 'SELECT',
              rowCount: 1,
              oid: 0,
              fields: [],
            };
          }
          if (sql.includes('::jsonb =')) {
            const [raw, roundTripped] = values;
            return {
              rows: [{ matches: raw === roundTripped } as never],
              command: 'SELECT',
              rowCount: 1,
              oid: 0,
              fields: [],
            };
          }
          throw new Error(`Unexpected local reader query: ${sql}`);
        },
      };
      return operation(queries);
    },
    async close() {},
  };
  return {
    database,
    put: (row: StoredVersion) => store.set(`${row.tenantId}:${row.versionId}`, row),
  };
}

const selection: PinnedWorkflowSelection = {
  tenantId: TENANT,
  versionId: VERSION_1,
  templateKey: fastV1.key,
  expectedDigest: DIGEST_1,
};

function snapshot(
  records: WorkflowCompletionLedger['records'] = [],
  values: Readonly<Record<string, unknown>> = {},
): PinnedNodeCompletionSnapshot {
  return {
    ledger: {
      tenantId: TENANT,
      runId: RUN,
      versionId: VERSION_1,
      ledger: { key: fastV1.key, version: fastV1.version, contentDigest: DIGEST_1, records },
    },
    outputs: { tenantId: TENANT, runId: RUN, versionId: VERSION_1, values },
  };
}

const base = (database: TenantDatabase, snap = snapshot()) => ({
  database,
  selection,
  runId: RUN,
  snapshot: snap,
  nodeId: 'start',
  event: EVENT,
  copyOutput: (value: unknown) => structuredClone(value),
});
const ticks = (...values: number[]) => {
  let index = 0;
  return () => values[index++]!;
};

describe('resumePinnedWorkflowNodeWithObservation', () => {
  it('observes execution on the pinned version when a newer revision appears during lookup', async () => {
    let db: ReturnType<typeof localReaderDouble>;
    db = localReaderDouble(
      [{ tenantId: TENANT, versionId: VERSION_1, contentDigest: DIGEST_1, document: fastV1 }],
      () =>
        db.put({
          tenantId: TENANT,
          versionId: VERSION_2,
          contentDigest: DIGEST_2,
          document: fastV2,
        }),
    );

    const observed = await resumePinnedWorkflowNodeWithObservation(
      base(db.database),
      ticks(10, 14),
    );
    expect(observed.result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(observed.observation).toEqual({
      run: { tenantId: TENANT, runId: RUN },
      workflow: { key: fastV1.key, version: fastV1.version, contentDigest: DIGEST_1 },
      node: { id: 'start', type: 'trigger' },
      startedAt: 10,
      finishedAt: 14,
      status: 'succeeded',
    });
  });

  it('rejects changed inputs during lookup before dispatch or clock sampling', async () => {
    const values: Record<string, unknown> = {};
    const snap = snapshot([], values);
    const db = localReaderDouble(
      [{ tenantId: TENANT, versionId: VERSION_1, contentDigest: DIGEST_1, document: fastV1 }],
      () => {
        values.start = 'private replacement';
      },
    );
    const clock = vi.fn(() => 1);
    await expect(
      resumePinnedWorkflowNodeWithObservation(base(db.database, snap), clock),
    ).rejects.toThrow('Resume inputs changed during pinned workflow lookup');
    expect(clock).not.toHaveBeenCalled();
  });

  it('returns no observation for repeated completion or a missing handler', async () => {
    const db = localReaderDouble([
      { tenantId: TENANT, versionId: VERSION_1, contentDigest: DIGEST_1, document: fastV1 },
    ]);
    const completed = await resumePinnedWorkflowNodeWithObservation(
      base(db.database, snapshot([{ nodeId: 'start', status: 'succeeded' }], { start: EVENT })),
      ticks(1, 2),
    );
    expect(completed).toEqual({ result: { kind: 'already_completed', nodeId: 'start' } });

    const unavailable = await resumePinnedWorkflowNodeWithObservation(
      {
        ...base(db.database),
        nodeId: 'route',
        snapshot: snapshot([{ nodeId: 'start', status: 'succeeded' }], { start: EVENT }),
      },
      ticks(3, 4),
    );
    expect(unavailable).toEqual({
      result: { kind: 'unavailable', nodeId: 'route', nodeType: 'routing' },
    });
  });

  it('observes handler failure without copying private output or error details into metadata', async () => {
    const db = localReaderDouble([
      { tenantId: TENANT, versionId: VERSION_1, contentDigest: DIGEST_1, document: fastV1 },
    ]);
    const privateOutput = 'private dependency payload';
    const observed = await resumePinnedWorkflowNodeWithObservation(
      {
        ...base(
          db.database,
          snapshot([{ nodeId: 'start', status: 'succeeded' }], { start: { privateOutput } }),
        ),
        nodeId: 'route',
        router: () => {
          throw new Error('private handler exception');
        },
      },
      ticks(20, 23),
    );
    expect(observed.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'route', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(observed.observation).toMatchObject({
      run: { tenantId: TENANT, runId: RUN },
      workflow: { key: fastV1.key, version: fastV1.version, contentDigest: DIGEST_1 },
      node: { id: 'route', type: 'routing' },
      startedAt: 20,
      finishedAt: 23,
      status: 'failed',
    });
    expect(JSON.stringify(observed.observation)).not.toContain(privateOutput);
    expect(JSON.stringify(observed.observation)).not.toContain('private handler exception');
  });
});
