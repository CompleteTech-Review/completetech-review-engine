import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection, TenantDatabase, TenantQueries } from '@ctr/db';
import {
  resumePinnedWorkflowNode,
  type PinnedNodeCompletionSnapshot,
} from '../src/resume-pinned-node.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const VERSION_1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VERSION_2_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DIGEST_1 = '1'.repeat(64);
const DIGEST_2 = '2'.repeat(64);
const RUN_1 = 'run-1';
const RUN_2 = 'run-2';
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
      ? { ...node, config: { preset: 'fixture-fast-v2' } }
      : node,
  ),
});

interface StoredVersion {
  tenantId: string;
  versionId: string;
  contentDigest: string;
  document: WorkflowDocument;
}

function createSyntheticTenantDatabase(initial: StoredVersion[]) {
  const store = new Map<string, StoredVersion>(
    initial.map((entry) => [`${entry.tenantId}:${entry.versionId}`, entry]),
  );
  let transactionCount = 0;

  const database: TenantDatabase = {
    async transaction<T>(
      tenantId: string,
      operation: (queries: TenantQueries) => Promise<T>,
    ): Promise<T> {
      transactionCount += 1;
      const queries: TenantQueries = {
        async query(sql: string, values: unknown[] = []) {
          if (sql.includes('FROM workflow_versions v')) {
            const [requestedTenant, requestedVersion] = values;
            const entry = store.get(`${String(requestedTenant)}:${String(requestedVersion)}`);
            if (!entry) {
              return { rows: [], command: 'SELECT', rowCount: 0, oid: 0, fields: [] };
            }
            const stages = entry.document.nodes.map((node, index) => ({
              stage_key: node.id,
              node_type: node.type,
              ordinal: index + 1,
              config: node.config,
              config_matches: true,
            }));
            return {
              rows: [
                {
                  document_text: JSON.stringify(entry.document),
                  version: entry.document.version,
                  content_hash: entry.contentDigest,
                  stages,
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
          throw new Error(`Unexpected query in synthetic database: ${sql}`);
        },
      };
      return operation(queries);
    },
    async close() {},
  };

  return {
    database,
    put(entry: StoredVersion) {
      store.set(`${entry.tenantId}:${entry.versionId}`, entry);
    },
    getTransactionCount() {
      return transactionCount;
    },
    resetTransactionCount() {
      transactionCount = 0;
    },
  };
}

// Copies typed-array bytes into independent buffers and rejects raw SharedArrayBuffers.
const copyFixtureOutput = (value: unknown): unknown => deserialize(serialize(value));

const selectionV1: PinnedWorkflowSelection = {
  tenantId: TENANT_A,
  versionId: VERSION_1_ID,
  templateKey: fastV1.key,
  expectedDigest: DIGEST_1,
};

function makeLedger(
  records: WorkflowCompletionLedger['records'] = [],
  overrides: Partial<WorkflowCompletionLedger> = {},
): WorkflowCompletionLedger {
  return {
    key: fastV1.key,
    version: fastV1.version,
    contentDigest: DIGEST_1,
    records,
    ...overrides,
  };
}

function makeSnapshot(
  records: WorkflowCompletionLedger['records'] = [],
  values: Readonly<Record<string, unknown>> = {},
  overrides: {
    ledgerTenantId?: string;
    ledgerRunId?: string;
    ledgerVersionId?: string;
    outputsTenantId?: string;
    outputsRunId?: string;
    outputsVersionId?: string;
    ledgerOverrides?: Partial<WorkflowCompletionLedger>;
  } = {},
): PinnedNodeCompletionSnapshot {
  return {
    ledger: {
      tenantId: overrides.ledgerTenantId ?? TENANT_A,
      runId: overrides.ledgerRunId ?? RUN_1,
      versionId: overrides.ledgerVersionId ?? VERSION_1_ID,
      ledger: makeLedger(records, overrides.ledgerOverrides),
    },
    outputs: {
      tenantId: overrides.outputsTenantId ?? TENANT_A,
      runId: overrides.outputsRunId ?? RUN_1,
      versionId: overrides.outputsVersionId ?? VERSION_1_ID,
      values,
    },
  };
}

describe('resumePinnedWorkflowNode', () => {
  it('restarts after a successful trigger and resumes downstream nodes on the pinned version', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);

    const start = await resumePinnedWorkflowNode({
      database: db.database,
      selection: selectionV1,
      runId: RUN_1,
      snapshot: makeSnapshot(),
      nodeId: 'start',
      event: EVENT,
      copyOutput: copyFixtureOutput,
    });
    expect(start).toEqual({
      kind: 'executed',
      record: { nodeId: 'start', status: 'succeeded' },
      outcome: 'succeeded',
      output: { type: 'pull_request', admitted: true },
    });
    if (start.kind !== 'executed' || start.outcome !== 'succeeded') {
      throw new Error('Expected trigger to succeed');
    }

    // Simulate process restart with a persisted snapshot containing the trigger record and output.
    const router = vi.fn().mockResolvedValue({ target: 'small' });
    const routed = await resumePinnedWorkflowNode({
      database: db.database,
      selection: selectionV1,
      runId: RUN_1,
      snapshot: makeSnapshot([start.record], { start: start.output }),
      nodeId: 'route',
      event: EVENT,
      copyOutput: copyFixtureOutput,
      router,
    });
    expect(router).toHaveBeenCalledTimes(1);
    expect(router).toHaveBeenCalledWith({
      preset: 'fixture-fast',
      dependencies: { start: { type: 'pull_request', admitted: true } },
    });
    expect(routed).toEqual({
      kind: 'executed',
      record: { nodeId: 'route', status: 'succeeded' },
      outcome: 'succeeded',
      output: { target: 'small' },
    });
  });

  it('keeps resuming on the pinned version when the template revision advances independently', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);

    // A newer revision of the same template key is published after the run started.
    db.put({
      tenantId: TENANT_A,
      versionId: VERSION_2_ID,
      contentDigest: DIGEST_2,
      document: fastV2,
    });

    const router = vi.fn().mockResolvedValue({ target: 'pinned' });
    const result = await resumePinnedWorkflowNode({
      database: db.database,
      selection: selectionV1,
      runId: RUN_1,
      snapshot: makeSnapshot([{ nodeId: 'start', status: 'succeeded' }], { start: EVENT }),
      nodeId: 'route',
      event: EVENT,
      copyOutput: copyFixtureOutput,
      router,
    });

    expect(router).toHaveBeenCalledWith({
      preset: 'fixture-fast',
      dependencies: { start: EVENT },
    });
    expect(result).toMatchObject({
      kind: 'executed',
      record: { nodeId: 'route', status: 'succeeded' },
      outcome: 'succeeded',
      output: { target: 'pinned' },
    });
  });

  it('returns already_completed without invoking handlers for repeated dispatch', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const router = vi.fn();

    const result = await resumePinnedWorkflowNode({
      database: db.database,
      selection: selectionV1,
      runId: RUN_1,
      snapshot: makeSnapshot(
        [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'route', status: 'succeeded' },
        ],
        { start: EVENT, route: { target: 'small' } },
      ),
      nodeId: 'route',
      event: EVENT,
      copyOutput: copyFixtureOutput,
      router,
    });

    expect(result).toEqual({ kind: 'already_completed', nodeId: 'route' });
    expect(router).not.toHaveBeenCalled();
  });

  it('preserves the unavailable result when a router or handler is absent', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const copyOutput = vi.fn(copyFixtureOutput);

    const routingResult = await resumePinnedWorkflowNode({
      database: db.database,
      selection: selectionV1,
      runId: RUN_1,
      snapshot: makeSnapshot([{ nodeId: 'start', status: 'succeeded' }], {}),
      nodeId: 'route',
      event: EVENT,
      copyOutput,
    });
    expect(routingResult).toEqual({ kind: 'unavailable', nodeId: 'route', nodeType: 'routing' });

    const specialistResult = await resumePinnedWorkflowNode({
      database: db.database,
      selection: selectionV1,
      runId: RUN_1,
      snapshot: makeSnapshot(
        [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'route', status: 'succeeded' },
        ],
        {},
      ),
      nodeId: 'targeted-review',
      event: EVENT,
      copyOutput,
    });
    expect(specialistResult).toEqual({
      kind: 'unavailable',
      nodeId: 'targeted-review',
      nodeType: 'specialist_agent',
    });
    expect(copyOutput).not.toHaveBeenCalled();
  });

  it('rejects missing dependency outputs before invoking any handler', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const router = vi.fn();

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection: selectionV1,
        runId: RUN_1,
        snapshot: makeSnapshot([{ nodeId: 'start', status: 'succeeded' }], {}),
        nodeId: 'route',
        event: EVENT,
        copyOutput: copyFixtureOutput,
        router,
      }),
    ).rejects.toThrow('Missing dependency output');
    expect(router).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'wrong key', ledgerOverrides: { key: 'other-workflow' } },
    { name: 'wrong version', ledgerOverrides: { version: 2 } },
    { name: 'wrong digest', ledgerOverrides: { contentDigest: DIGEST_2 } },
    {
      name: 'unknown node record',
      records: [{ nodeId: 'missing-node', status: 'succeeded' as const }],
    },
    {
      name: 'child completed without predecessor',
      records: [{ nodeId: 'route', status: 'succeeded' as const }],
    },
  ])('rejects mismatched ledger ($name) before invoking any handler', async (caseItem) => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const router = vi.fn();

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection: selectionV1,
        runId: RUN_1,
        snapshot: makeSnapshot(
          caseItem.records ?? [{ nodeId: 'start', status: 'succeeded' }],
          { start: EVENT },
          caseItem.ledgerOverrides ? { ledgerOverrides: caseItem.ledgerOverrides } : undefined,
        ),
        nodeId: 'route',
        event: EVENT,
        copyOutput: copyFixtureOutput,
        router,
      }),
    ).rejects.toThrow();
    expect(router).not.toHaveBeenCalled();
  });

  it('rejects a descendant when a dependency failed and does not invoke its handler', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const specialist = vi.fn();

    const failedRoute = await resumePinnedWorkflowNode({
      database: db.database,
      selection: selectionV1,
      runId: RUN_1,
      snapshot: makeSnapshot([{ nodeId: 'start', status: 'succeeded' }], { start: EVENT }),
      nodeId: 'route',
      event: EVENT,
      copyOutput: copyFixtureOutput,
      router: () => {
        throw new Error('sensitive internal detail');
      },
    });
    expect(failedRoute).toEqual({
      kind: 'executed',
      record: { nodeId: 'route', status: 'failed' },
      outcome: 'handler_failed',
    });

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection: selectionV1,
        runId: RUN_1,
        snapshot: makeSnapshot(
          [
            { nodeId: 'start', status: 'succeeded' },
            { nodeId: 'route', status: 'failed' },
          ],
          { start: EVENT },
        ),
        nodeId: 'targeted-review',
        event: EVENT,
        copyOutput: copyFixtureOutput,
        handlers: { specialist_agent: specialist },
      }),
    ).rejects.toThrow('Workflow node is not ready');
    expect(specialist).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'ledger tenant differs', overrides: { ledgerTenantId: TENANT_B } },
    { name: 'outputs tenant differs', overrides: { outputsTenantId: TENANT_B } },
    { name: 'ledger run differs', overrides: { ledgerRunId: RUN_2 } },
    { name: 'outputs run differs', overrides: { outputsRunId: RUN_2 } },
    { name: 'ledger version differs', overrides: { ledgerVersionId: VERSION_2_ID } },
    { name: 'outputs version differs', overrides: { outputsVersionId: VERSION_2_ID } },
  ])(
    'rejects snapshot binding disagreement ($name) before reading or invoking any handler',
    async ({ overrides }) => {
      const db = createSyntheticTenantDatabase([
        {
          tenantId: TENANT_A,
          versionId: VERSION_1_ID,
          contentDigest: DIGEST_1,
          document: fastV1,
        },
      ]);
      const router = vi.fn();

      await expect(
        resumePinnedWorkflowNode({
          database: db.database,
          selection: selectionV1,
          runId: RUN_1,
          snapshot: makeSnapshot(
            [{ nodeId: 'start', status: 'succeeded' }],
            { start: EVENT },
            overrides,
          ),
          nodeId: 'route',
          event: EVENT,
          copyOutput: copyFixtureOutput,
          router,
        }),
      ).rejects.toThrow();
      expect(db.getTransactionCount()).toBe(0);
      expect(router).not.toHaveBeenCalled();
    },
  );

  it('rejects empty or padded runId before reading or invoking any handler', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const router = vi.fn();

    for (const runId of ['', '   ', ` ${RUN_1}`]) {
      await expect(
        resumePinnedWorkflowNode({
          database: db.database,
          selection: selectionV1,
          runId,
          snapshot: makeSnapshot(),
          nodeId: 'start',
          event: EVENT,
          copyOutput: copyFixtureOutput,
          router,
        }),
      ).rejects.toThrow('Invalid run id');
    }
    expect(db.getTransactionCount()).toBe(0);
    expect(router).not.toHaveBeenCalled();
  });

  it('rejects cross-tenant selection and digest mismatch without invoking any handler', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const router = vi.fn();

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection: { ...selectionV1, tenantId: TENANT_B },
        runId: RUN_1,
        snapshot: makeSnapshot(
          [{ nodeId: 'start', status: 'succeeded' }],
          { start: EVENT },
          { ledgerTenantId: TENANT_B, outputsTenantId: TENANT_B },
        ),
        nodeId: 'route',
        event: EVENT,
        copyOutput: copyFixtureOutput,
        router,
      }),
    ).rejects.toThrow('Workflow pin mismatch');

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection: { ...selectionV1, expectedDigest: DIGEST_2 },
        runId: RUN_1,
        snapshot: makeSnapshot(
          [{ nodeId: 'start', status: 'succeeded' }],
          { start: EVENT },
          { ledgerOverrides: { contentDigest: DIGEST_2 } },
        ),
        nodeId: 'route',
        event: EVENT,
        copyOutput: copyFixtureOutput,
        router,
      }),
    ).rejects.toThrow('Workflow pin mismatch');
    expect(router).not.toHaveBeenCalled();
  });

  it('rejects an unadmitted event before invoking any handler', async () => {
    const db = createSyntheticTenantDatabase([
      {
        tenantId: TENANT_A,
        versionId: VERSION_1_ID,
        contentDigest: DIGEST_1,
        document: fastV1,
      },
    ]);
    const router = vi.fn();

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection: selectionV1,
        runId: RUN_1,
        snapshot: makeSnapshot([{ nodeId: 'start', status: 'succeeded' }], { start: EVENT }),
        nodeId: 'route',
        event: { type: 'pull_request', admitted: false } as never,
        copyOutput: copyFixtureOutput,
        router,
      }),
    ).rejects.toThrow('Admitted pull request event required');
    expect(router).not.toHaveBeenCalled();
  });
});
