import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { buildSharedPrContext, type SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_CHAIN_LENGTH = 64;
const READBACK_ERROR = 'Derived context chain readback unavailable';

const tenantId = '00000000-0000-0000-0000-000000000001';
const runId = '00000000-0000-0000-0000-000000000002';
const rootId = '00000000-0000-0000-0000-000000000003';
const repositoryId = '00000000-0000-0000-0000-000000000004';
const installationId = '00000000-0000-0000-0000-000000000005';
const pullRequestId = '00000000-0000-0000-0000-000000000006';
const commitSnapshotId = '00000000-0000-0000-0000-000000000007';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'f'.repeat(40);

const snapshotIds = {
  turn1: '00000000-0000-0000-0000-000000000011',
  turn2: '00000000-0000-0000-0000-000000000012',
  turn3: '00000000-0000-0000-0000-000000000013',
  after: '00000000-0000-0000-0000-000000000014',
} as const;

const pinnedBinding = { tenantId, runId, headSha };
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const digest = 'b'.repeat(64);
const turnConfig = {
  ...model,
  context: 'fresh',
  timeoutMs: 1000,
  maxOutputTokens: 64,
  maxCostMicrousd: 100,
};

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'turn-context-replay-lineage',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'turn1', type: 'model_turn', dependsOn: ['start'], config: turnConfig },
    {
      id: 'turn2',
      type: 'model_turn',
      dependsOn: ['turn1'],
      config: { ...turnConfig, context: 'continued' },
    },
    {
      id: 'turn3',
      type: 'model_turn',
      dependsOn: ['turn2'],
      config: { ...turnConfig, context: 'continued' },
    },
    {
      id: 'after',
      type: 'model_turn',
      dependsOn: ['turn3'],
      config: { ...turnConfig, context: 'fresh' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['after'], config: {} },
  ],
});

const event = { type: 'pull_request' as const, admitted: true as const };

const turnOutputs = {
  turn1: 'café résumé 日本語 😀 — turn1 finding',
  turn2: 'naïve 東京 🔐 — turn2 continuation',
  turn3: 'über Ελληνικά 🚀 — turn3 synthesis',
  after: 'fresh-after-prior-work — clean pass',
} as const;

interface RecordedSnapshotRow {
  readonly id: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly parentId: string;
  readonly repositoryId: string;
  readonly pullRequestId: string;
  readonly pullRequestNumber: number;
  readonly commitSnapshotId: string;
  readonly contentHash: string;
}

interface ChainNode {
  readonly id: string;
  readonly encodedBytes: Uint8Array;
}

interface ChainReadbackRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly rootId: string;
  readonly chain: readonly ChainNode[];
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

/**
 * Local byte comparison fixture modeled on the derived context chain readback contract.
 * Checks internal consistency of caller-supplied lineage and bytes only; it does not
 * authenticate storage provenance or choose a trusted root source.
 */
function createLocalChainReadbackFixture() {
  const rows = new Map<string, RecordedSnapshotRow>();

  return {
    record(entry: {
      id: string;
      parentId: string;
      headSha: string;
      encodedBytes: Uint8Array;
    }): RecordedSnapshotRow {
      if (rows.has(entry.id) || entry.id === entry.parentId) throw new Error('duplicate_snapshot');
      const row: RecordedSnapshotRow = Object.freeze({
        id: entry.id,
        tenantId,
        runId,
        headSha: entry.headSha,
        parentId: entry.parentId,
        repositoryId,
        pullRequestId,
        pullRequestNumber: 7,
        commitSnapshotId,
        contentHash: sha256Hex(entry.encodedBytes),
      });
      rows.set(row.id, row);
      return row;
    },
    verify(request: ChainReadbackRequest) {
      try {
        if (!request || typeof request !== 'object') throw new Error();
        const {
          tenantId: reqTenant,
          runId: reqRun,
          headSha: reqHead,
          rootId: reqRoot,
          chain,
        } = request;
        if (
          !UUID.test(reqTenant) ||
          !UUID.test(reqRun) ||
          !UUID.test(reqRoot) ||
          !SHA.test(reqHead) ||
          !Array.isArray(chain) ||
          chain.length < 1 ||
          chain.length > MAX_CHAIN_LENGTH
        ) {
          throw new Error();
        }

        const seen = new Set<string>([reqRoot]);
        const nodes: ChainNode[] = [];
        for (const item of chain) {
          if (
            !item ||
            !UUID.test(item.id) ||
            seen.has(item.id) ||
            !(item.encodedBytes instanceof Uint8Array) ||
            item.encodedBytes.byteLength < 1 ||
            item.encodedBytes.byteLength > MAX_BYTES
          ) {
            throw new Error();
          }
          seen.add(item.id);
          nodes.push({ id: item.id, encodedBytes: Uint8Array.from(item.encodedBytes) });
        }

        let expectedParentId = reqRoot;
        let anchor:
          | {
              repositoryId: string;
              pullRequestId: string;
              pullRequestNumber: number;
              commitSnapshotId: string;
            }
          | undefined;
        const verified: RecordedSnapshotRow[] = [];

        for (const node of nodes) {
          const contentHash = sha256Hex(node.encodedBytes);
          const row = rows.get(node.id);
          if (
            !row ||
            row.id !== node.id ||
            row.tenantId !== reqTenant ||
            row.runId !== reqRun ||
            row.headSha !== reqHead ||
            row.parentId !== expectedParentId ||
            row.contentHash !== contentHash ||
            !SHA256.test(row.contentHash)
          ) {
            throw new Error();
          }
          if (!anchor) {
            anchor = {
              repositoryId: row.repositoryId,
              pullRequestId: row.pullRequestId,
              pullRequestNumber: row.pullRequestNumber,
              commitSnapshotId: row.commitSnapshotId,
            };
          } else if (
            row.repositoryId !== anchor.repositoryId ||
            row.pullRequestId !== anchor.pullRequestId ||
            row.pullRequestNumber !== anchor.pullRequestNumber ||
            row.commitSnapshotId !== anchor.commitSnapshotId
          ) {
            throw new Error();
          }
          verified.push(Object.freeze({ ...row }));
          expectedParentId = node.id;
        }

        if (!anchor || verified.length !== nodes.length) throw new Error();
        return Object.freeze({
          tenantId: reqTenant,
          runId: reqRun,
          headSha: reqHead,
          rootId: reqRoot,
          repositoryId: anchor.repositoryId,
          pullRequestId: anchor.pullRequestId,
          pullRequestNumber: anchor.pullRequestNumber,
          commitSnapshotId: anchor.commitSnapshotId,
          snapshots: Object.freeze(verified),
        });
      } catch {
        throw new Error(READBACK_ERROR);
      }
    },
  };
}

function realSharedContext() {
  const contextBinding = {
    ...pinnedBinding,
    snapshotId: rootId,
    repositoryId,
    pullNumber: 7,
    app: 'review',
    installationId,
    githubAppId: 11,
    githubInstallationId: 12,
    githubRepositoryId: 13,
    owner: 'fixture-owner',
    repo: 'fixture-repo',
  };
  const captureDocument = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 12,
    repositoryId: 13,
    owner: contextBinding.owner,
    repo: contextBinding.repo,
    pullNumber: contextBinding.pullNumber,
    headSha,
    baseSha: 'c'.repeat(40),
    mergeBaseSha: 'd'.repeat(40),
    files: [],
    diff: '',
  });
  const section = () => ({
    formatVersion: 1,
    status: 'complete',
    tenantId,
    runId,
    snapshotId: rootId,
    headSha,
    sourceId: 'offline-fixture',
    sourceDigest: 'e'.repeat(64),
    items: [],
  });
  return buildSharedPrContext({
    binding: contextBinding,
    capture: {
      document: captureDocument,
      contentHash: createHash('sha256').update(captureDocument).digest('hex'),
      tenantId,
      runId,
      snapshotId: rootId,
      repositoryId,
      pullNumber: contextBinding.pullNumber,
      headSha,
      app: 'review',
      installationId,
      githubAppId: contextBinding.githubAppId,
    },
    auxiliary: { symbols: section(), requirements: section(), evidence: section() },
    budgetBytes: 10000,
  });
}

function dispatchInput(nodeId: string, records: WorkflowCompletionLedger['records']) {
  return {
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId,
    event,
    outputs: Object.fromEntries(
      records
        .filter((record) => record.status === 'succeeded')
        .map((record) => [record.nodeId, {}]),
    ),
    copyOutput: structuredClone,
  };
}

function createCapturingExecutor(captured: Map<string, Uint8Array>): SyntheticTurnExecutor {
  return async (request) => {
    captured.set(request.nodeId, Buffer.from(request.context.encodedContext, 'utf8'));
    const output = turnOutputs[request.nodeId as keyof typeof turnOutputs];
    return {
      binding: request.binding,
      nodeId: request.nodeId,
      model: request.model,
      output,
      outputTokens: 4,
      costMicrousd: 10,
    };
  };
}

describe('turn context replay lineage', () => {
  it('replays a multibyte continued chain and a fresh turn after prior work against recorded bytes', async () => {
    const base = realSharedContext();
    const initialCaptured = new Map<string, Uint8Array>();
    const initialDispatcher = createModelNodeDispatcher({
      binding: pinnedBinding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: createCapturingExecutor(initialCaptured),
      maxStoreBytes: 100000,
      initial: [{ binding: pinnedBinding, nodeId: 'start', content: 'source' }],
    });

    const records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }];
    for (const nodeId of ['turn1', 'turn2', 'turn3', 'after'] as const) {
      const result = await initialDispatcher.dispatch(dispatchInput(nodeId, records));
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed') throw new Error('expected executed result');
      records.push(result.record);
    }

    const turn1Bytes = initialCaptured.get('turn1')!;
    const turn2Bytes = initialCaptured.get('turn2')!;
    const turn3Bytes = initialCaptured.get('turn3')!;
    const afterBytes = initialCaptured.get('after')!;

    // Confirm multibyte transcript content reached continued turns and stayed out of the fresh turn.
    const turn2Text = Buffer.from(turn2Bytes).toString('utf8');
    const turn3Text = Buffer.from(turn3Bytes).toString('utf8');
    const afterText = Buffer.from(afterBytes).toString('utf8');
    expect(turn2Text).toContain(turnOutputs.turn1);
    expect(turn3Text).toContain(turnOutputs.turn1);
    expect(turn3Text).toContain(turnOutputs.turn2);
    expect(Buffer.byteLength(turn3Text, 'utf8')).toBeGreaterThan(turn3Text.length);
    expect(afterText).toContain('ctr-shared-pr-context-v1');
    expect(afterText).not.toContain(turnOutputs.turn1);
    expect(afterText).not.toContain(turnOutputs.turn2);
    expect(afterText).not.toContain(turnOutputs.turn3);

    // Record the captured bytes in the local chain readback fixture.
    const fixture = createLocalChainReadbackFixture();
    fixture.record({ id: snapshotIds.turn1, parentId: rootId, headSha, encodedBytes: turn1Bytes });
    fixture.record({
      id: snapshotIds.turn2,
      parentId: snapshotIds.turn1,
      headSha,
      encodedBytes: turn2Bytes,
    });
    fixture.record({
      id: snapshotIds.turn3,
      parentId: snapshotIds.turn2,
      headSha,
      encodedBytes: turn3Bytes,
    });
    fixture.record({ id: snapshotIds.after, parentId: rootId, headSha, encodedBytes: afterBytes });

    // Restore predecessor material into a fresh dispatcher and replay turn3 and after.
    const restoredTurn1 = initialDispatcher.read('turn1');
    const restoredTurn2 = initialDispatcher.read('turn2');
    expect(restoredTurn1).toBeDefined();
    expect(restoredTurn2).toBeDefined();

    const replayCaptured = new Map<string, Uint8Array>();
    const replayDispatcher = createModelNodeDispatcher({
      binding: pinnedBinding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: createCapturingExecutor(replayCaptured),
      maxStoreBytes: 100000,
      initial: [
        { binding: pinnedBinding, nodeId: 'start', content: 'source' },
        restoredTurn1!,
        restoredTurn2!,
      ],
    });

    const replayRecords: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'turn1', status: 'succeeded' },
      { nodeId: 'turn2', status: 'succeeded' },
    ];
    const replayedTurn3 = await replayDispatcher.dispatch(dispatchInput('turn3', replayRecords));
    expect(replayedTurn3).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (replayedTurn3.kind !== 'executed') throw new Error('expected executed replay turn3');

    const replayedAfter = await replayDispatcher.dispatch(
      dispatchInput('after', [...replayRecords, replayedTurn3.record]),
    );
    expect(replayedAfter).toMatchObject({ kind: 'executed', outcome: 'succeeded' });

    const replayedTurn3Bytes = replayCaptured.get('turn3')!;
    const replayedAfterBytes = replayCaptured.get('after')!;
    expect(Buffer.from(replayedTurn3Bytes).equals(Buffer.from(turn3Bytes))).toBe(true);
    expect(Buffer.from(replayedAfterBytes).equals(Buffer.from(afterBytes))).toBe(true);

    const verifiedContinued = fixture.verify({
      tenantId,
      runId,
      headSha,
      rootId,
      chain: [
        { id: snapshotIds.turn1, encodedBytes: turn1Bytes },
        { id: snapshotIds.turn2, encodedBytes: turn2Bytes },
        { id: snapshotIds.turn3, encodedBytes: replayedTurn3Bytes },
      ],
    });
    expect(verifiedContinued.headSha).toBe(headSha);
    expect(verifiedContinued.rootId).toBe(rootId);
    expect(verifiedContinued.snapshots.map((s) => [s.parentId, s.id])).toEqual([
      [rootId, snapshotIds.turn1],
      [snapshotIds.turn1, snapshotIds.turn2],
      [snapshotIds.turn2, snapshotIds.turn3],
    ]);

    const verifiedFresh = fixture.verify({
      tenantId,
      runId,
      headSha,
      rootId,
      chain: [{ id: snapshotIds.after, encodedBytes: replayedAfterBytes }],
    });
    expect(verifiedFresh.headSha).toBe(headSha);
    expect(verifiedFresh.rootId).toBe(rootId);
    expect(verifiedFresh.snapshots.map((s) => [s.parentId, s.id])).toEqual([
      [rootId, snapshotIds.after],
    ]);
  });

  it('rejects swapped ancestors, modified predecessor bytes, and a substituted head commit', async () => {
    const base = realSharedContext();
    const captured = new Map<string, Uint8Array>();
    const dispatcher = createModelNodeDispatcher({
      binding: pinnedBinding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: createCapturingExecutor(captured),
      maxStoreBytes: 100000,
      initial: [{ binding: pinnedBinding, nodeId: 'start', content: 'source' }],
    });

    const records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }];
    for (const nodeId of ['turn1', 'turn2', 'turn3'] as const) {
      const result = await dispatcher.dispatch(dispatchInput(nodeId, records));
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed') throw new Error('expected executed result');
      records.push(result.record);
    }

    const turn1Bytes = captured.get('turn1')!;
    const turn2Bytes = captured.get('turn2')!;
    const turn3Bytes = captured.get('turn3')!;

    const fixture = createLocalChainReadbackFixture();
    fixture.record({ id: snapshotIds.turn1, parentId: rootId, headSha, encodedBytes: turn1Bytes });
    fixture.record({
      id: snapshotIds.turn2,
      parentId: snapshotIds.turn1,
      headSha,
      encodedBytes: turn2Bytes,
    });
    fixture.record({
      id: snapshotIds.turn3,
      parentId: snapshotIds.turn2,
      headSha,
      encodedBytes: turn3Bytes,
    });

    // Swapping two ancestors must fail readback verification with a generic error.
    expect(() =>
      fixture.verify({
        tenantId,
        runId,
        headSha,
        rootId,
        chain: [
          { id: snapshotIds.turn2, encodedBytes: turn2Bytes },
          { id: snapshotIds.turn1, encodedBytes: turn1Bytes },
          { id: snapshotIds.turn3, encodedBytes: turn3Bytes },
        ],
      }),
    ).toThrow(READBACK_ERROR);

    // Changing a single byte inside a predecessor's encoded multibyte context must fail.
    const tamperedTurn2 = Uint8Array.from(turn2Bytes);
    const multibyteIndex = Buffer.from(tamperedTurn2).indexOf(Buffer.from('日本語', 'utf8'));
    expect(multibyteIndex).toBeGreaterThan(-1);
    tamperedTurn2[multibyteIndex] = tamperedTurn2[multibyteIndex]! ^ 0x01;
    expect(() =>
      fixture.verify({
        tenantId,
        runId,
        headSha,
        rootId,
        chain: [
          { id: snapshotIds.turn1, encodedBytes: turn1Bytes },
          { id: snapshotIds.turn2, encodedBytes: tamperedTurn2 },
          { id: snapshotIds.turn3, encodedBytes: turn3Bytes },
        ],
      }),
    ).toThrow(READBACK_ERROR);

    // Substituting a different head commit SHA must fail even with identical bytes and parents.
    expect(() =>
      fixture.verify({
        tenantId,
        runId,
        headSha: otherHeadSha,
        rootId,
        chain: [
          { id: snapshotIds.turn1, encodedBytes: turn1Bytes },
          { id: snapshotIds.turn2, encodedBytes: turn2Bytes },
          { id: snapshotIds.turn3, encodedBytes: turn3Bytes },
        ],
      }),
    ).toThrow(READBACK_ERROR);

    // The generic error must not leak snapshot IDs, digests, or raw transcript content.
    try {
      fixture.verify({
        tenantId,
        runId,
        headSha: otherHeadSha,
        rootId,
        chain: [{ id: snapshotIds.turn2, encodedBytes: tamperedTurn2 }],
      });
      throw new Error('expected failure');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toBe(READBACK_ERROR);
      expect(message).not.toContain(snapshotIds.turn2);
      expect(message).not.toContain(turnOutputs.turn1);
      expect(message).not.toContain(otherHeadSha);
    }
  });
});
