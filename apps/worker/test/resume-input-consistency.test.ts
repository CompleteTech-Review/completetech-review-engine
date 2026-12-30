import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { PinnedWorkflowSelection, TenantDatabase, TenantQueries } from '@ctr/db';
import {
  resumePinnedWorkflowNode,
  type PinnedNodeCompletionSnapshot,
} from '../src/resume-pinned-node.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const digest = '1'.repeat(64);
const runId = 'run-1';
const event = { type: 'pull_request' as const, admitted: true as const };
const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const selection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: document.key,
  expectedDigest: digest,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function makeSnapshot(
  records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }],
  values: Readonly<Record<string, unknown>> = { start: { origin: 'captured' } },
): PinnedNodeCompletionSnapshot {
  return {
    ledger: {
      tenantId,
      runId,
      versionId,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    },
    outputs: { tenantId, runId, versionId, values },
  };
}

function createDeferredDatabase() {
  const entered = deferred<void>();
  const release = deferred<void>();
  const database: TenantDatabase = {
    async transaction<T>(_tenantId: string, operation: (queries: TenantQueries) => Promise<T>) {
      entered.resolve();
      await release.promise;
      const queries: TenantQueries = {
        async query(sql: string, values: unknown[] = []) {
          if (sql.includes('FROM workflow_versions v')) {
            return {
              rows: [
                {
                  document_text: JSON.stringify(document),
                  version: document.version,
                  content_hash: digest,
                  stages: document.nodes.map((node, index) => ({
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
          throw new Error(`Unexpected query: ${sql}`);
        },
      };
      return operation(queries);
    },
    async close() {},
  };
  return { database, entered: entered.promise, release: () => release.resolve() };
}

const copyOutput = (value: unknown) => structuredClone(value);

describe('resume input consistency', () => {
  it('rejects a changed selection before dispatch', async () => {
    const db = createDeferredDatabase();
    const mutableSelection = { ...selection };
    const router = vi.fn();
    const pending = resumePinnedWorkflowNode({
      database: db.database,
      selection: mutableSelection,
      runId,
      snapshot: makeSnapshot(),
      nodeId: 'route',
      event,
      copyOutput,
      router,
    });
    await db.entered;
    mutableSelection.versionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    db.release();
    await expect(pending).rejects.toThrow('Resume inputs changed during pinned workflow lookup');
    expect(router).not.toHaveBeenCalled();
  });

  it('rejects replaced output maps and mutated ledger records without exposing either to a handler', async () => {
    const db = createDeferredDatabase();
    const snapshot = makeSnapshot();
    const router = vi.fn();
    const pending = resumePinnedWorkflowNode({
      database: db.database,
      selection,
      runId,
      snapshot,
      nodeId: 'route',
      event,
      copyOutput,
      router,
    });
    await db.entered;
    (snapshot.outputs as { values: Readonly<Record<string, unknown>> }).values = {
      start: { origin: 'substituted' },
    };
    (snapshot.ledger.ledger.records[0] as { status: 'succeeded' | 'failed' }).status = 'failed';
    db.release();
    await expect(pending).rejects.toThrow('Resume inputs changed during pinned workflow lookup');
    expect(router).not.toHaveBeenCalled();
  });

  it('keeps stable resumes on the captured ledger and outputs while completed work stays lazy', async () => {
    const db = createDeferredDatabase();
    const snapshot = makeSnapshot(
      [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
      ],
      {},
    );
    const copy = vi.fn(copyOutput);
    const router = vi.fn();
    const pending = resumePinnedWorkflowNode({
      database: db.database,
      selection,
      runId,
      snapshot,
      nodeId: 'route',
      event,
      copyOutput: copy,
      router,
    });
    await db.entered;
    db.release();
    await expect(pending).resolves.toEqual({ kind: 'already_completed', nodeId: 'route' });
    expect(copy).not.toHaveBeenCalled();
    expect(router).not.toHaveBeenCalled();
  });
});
