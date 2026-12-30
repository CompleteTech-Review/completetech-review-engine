import { describe, expect, it } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import {
  decideRecordedFallbackSubstitution,
  type FallbackDecisionIdentity,
  type FallbackDecisionReceipt,
  type FallbackReceiptPort,
  type RecordedFallbackInput,
  type VersionedFallbackList,
} from '../src/fallback-receipt.js';

const modelA = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const modelB = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
const modelC = { modelId: '33333333-3333-3333-3333-333333333333', modelVersion: 1 };

const openai = registryProviderFingerprint('openai');
const anthropic = registryProviderFingerprint('anthropic');
const mock = registryProviderFingerprint('mock');

const tenantA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const tenantB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const listId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

const pinnedList: VersionedFallbackList = {
  id: listId,
  version: 7,
  members: [modelA, modelB, modelC],
};

function makeInput(overrides: Partial<RecordedFallbackInput> = {}): RecordedFallbackInput {
  return {
    tenantId: tenantA,
    runId: 'run-42',
    stage: 'verifier',
    decisionId: 'fallback-1',
    listReference: { id: pinnedList.id, version: pinnedList.version },
    snapshot: [
      {
        reference: modelA,
        providerId: 'openai',
        providerFingerprint: openai,
        available: true,
      },
      {
        reference: modelB,
        providerId: 'anthropic',
        providerFingerprint: anthropic,
        available: true,
      },
      {
        reference: modelC,
        providerId: 'mock',
        providerFingerprint: mock,
        available: true,
      },
    ],
    blockedProviders: [],
    blockedModels: [],
    otherReviewerFingerprints: [],
    ...overrides,
  };
}

function identityKey(identity: FallbackDecisionIdentity): string {
  return JSON.stringify([identity.tenantId, identity.runId, identity.stage, identity.decisionId]);
}

function canonicalReceipt(receipt: FallbackDecisionReceipt): string {
  return JSON.stringify({
    tenantId: receipt.tenantId,
    runId: receipt.runId,
    stage: receipt.stage,
    decisionId: receipt.decisionId,
    listPin: { id: receipt.listPin.id, version: receipt.listPin.version },
    selected: {
      modelId: receipt.selected.modelId,
      modelVersion: receipt.selected.modelVersion,
    },
    providerFingerprint: receipt.providerFingerprint,
    rejected: receipt.rejected.map((entry) => ({
      reference: {
        modelId: entry.reference.modelId,
        modelVersion: entry.reference.modelVersion,
      },
      reason: entry.reason,
    })),
  });
}

function createBarrier(parties: number) {
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    async wait() {
      arrived += 1;
      if (arrived === parties) release();
      await gate;
    },
  };
}

interface StoreOptions {
  barrier?: ReturnType<typeof createBarrier>;
  dropAckAfterCommit?: boolean;
  events?: string[];
  listsByTenant?: ReadonlyMap<string, VersionedFallbackList>;
}

function createContentionStore() {
  const receipts = new Map<string, FallbackDecisionReceipt>();
  let inserts = 0;
  let identicalReplays = 0;
  let conflicts = 0;
  let reads = 0;

  return {
    receipts,
    get inserts() {
      return inserts;
    },
    get identicalReplays() {
      return identicalReplays;
    },
    get conflicts() {
      return conflicts;
    },
    get reads() {
      return reads;
    },
    port(options: StoreOptions = {}): FallbackReceiptPort {
      let dropNextAck = options.dropAckAfterCommit ?? false;
      return {
        async readList(tenantId, reference) {
          reads += 1;
          options.events?.push(`read:start:${tenantId}`);
          await Promise.resolve();
          const list = options.listsByTenant?.get(tenantId) ?? pinnedList;
          options.events?.push(`read:done:${tenantId}`);
          return reference.id === list.id && reference.version === list.version ? list : null;
        },
        async compareAndRecord(receipt) {
          options.events?.push(`record:enter:${receipt.tenantId}`);
          if (options.barrier) await options.barrier.wait();
          options.events?.push(`record:commit:${receipt.tenantId}`);

          const key = identityKey(receipt);
          const existing = receipts.get(key);
          if (!existing) {
            receipts.set(key, structuredClone(receipt));
            inserts += 1;
            if (dropNextAck) {
              dropNextAck = false;
              throw new Error('simulated lost acknowledgement after commit');
            }
            return 'recorded';
          }
          if (canonicalReceipt(existing) === canonicalReceipt(receipt)) {
            identicalReplays += 1;
            return 'identical';
          }
          conflicts += 1;
          return 'conflict';
        },
      };
    },
  };
}

describe('fallback recording contention', () => {
  it('allows one winner and marks the other incomplete when concurrent callers see different availability', async () => {
    const store = createContentionStore();
    const barrier = createBarrier(2);
    const events: string[] = [];

    const firstInput = makeInput();
    const secondInput = makeInput({
      snapshot: [
        {
          reference: modelA,
          providerId: 'openai',
          providerFingerprint: openai,
          available: false,
        },
        {
          reference: modelB,
          providerId: 'anthropic',
          providerFingerprint: anthropic,
          available: true,
        },
        {
          reference: modelC,
          providerId: 'mock',
          providerFingerprint: mock,
          available: true,
        },
      ],
    });

    const [first, second] = await Promise.all([
      decideRecordedFallbackSubstitution(firstInput, store.port({ barrier, events })),
      decideRecordedFallbackSubstitution(secondInput, store.port({ barrier, events })),
    ]);

    expect(store.reads).toBe(2);
    const lastReadDone = Math.max(
      events.indexOf(`read:done:${tenantA}`),
      events.lastIndexOf(`read:done:${tenantA}`),
    );
    const firstCommit = events.indexOf(`record:commit:${tenantA}`);
    expect(lastReadDone).toBeGreaterThan(-1);
    expect(firstCommit).toBeGreaterThan(lastReadDone);

    const results = [first, second];
    const winners = results.filter((r) => r.outcome === 'substituted');
    const losers = results.filter((r) => r.outcome === 'incomplete');
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ outcome: 'incomplete', reason: 'record_conflict' }]);

    expect(store.receipts.size).toBe(1);
    expect(store.inserts).toBe(1);
    expect(store.conflicts).toBe(1);

    const winner = winners[0]!;
    const stored = store.receipts.get(identityKey(firstInput))!;
    expect(winner.replay).toBe('recorded');
    expect(stored).toEqual({
      tenantId: firstInput.tenantId,
      runId: firstInput.runId,
      stage: firstInput.stage,
      decisionId: firstInput.decisionId,
      listPin: { id: pinnedList.id, version: pinnedList.version },
      selected: winner.selected,
      providerFingerprint: winner.providerFingerprint,
      rejected: winner.rejected,
    });
  });

  it('allows one winner and marks the other incomplete when concurrent callers see different independence snapshots', async () => {
    const store = createContentionStore();
    const barrier = createBarrier(2);
    const events: string[] = [];

    const firstInput = makeInput({ otherReviewerFingerprints: [] });
    const secondInput = makeInput({ otherReviewerFingerprints: [openai] });

    const [first, second] = await Promise.all([
      decideRecordedFallbackSubstitution(firstInput, store.port({ barrier, events })),
      decideRecordedFallbackSubstitution(secondInput, store.port({ barrier, events })),
    ]);

    const firstCommit = events.indexOf(`record:commit:${tenantA}`);
    expect(events.slice(0, firstCommit).filter((e) => e.startsWith('read:done:'))).toHaveLength(2);

    const winners = [first, second].filter((r) => r.outcome === 'substituted');
    const losers = [first, second].filter((r) => r.outcome === 'incomplete');
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ outcome: 'incomplete', reason: 'record_conflict' }]);
    expect(store.receipts.size).toBe(1);
    expect(store.inserts).toBe(1);
    expect(store.conflicts).toBe(1);

    const stored = store.receipts.get(identityKey(firstInput))!;
    expect(stored.selected).toEqual(winners[0]!.selected);
    expect(stored.providerFingerprint).toBe(winners[0]!.providerFingerprint);
    expect(stored.rejected).toEqual(winners[0]!.rejected);
  });

  it('stores a single receipt and returns an identical replay for concurrent identical snapshots', async () => {
    const store = createContentionStore();
    const barrier = createBarrier(2);
    const events: string[] = [];

    const sharedInput = makeInput({
      otherReviewerFingerprints: [openai],
      snapshot: [
        {
          reference: modelA,
          providerId: 'openai',
          providerFingerprint: openai,
          available: true,
        },
        {
          reference: modelB,
          providerId: 'anthropic',
          providerFingerprint: anthropic,
          available: false,
        },
        {
          reference: modelC,
          providerId: 'mock',
          providerFingerprint: mock,
          available: true,
        },
      ],
    });

    const [first, second] = await Promise.all([
      decideRecordedFallbackSubstitution(
        structuredClone(sharedInput),
        store.port({ barrier, events }),
      ),
      decideRecordedFallbackSubstitution(
        structuredClone(sharedInput),
        store.port({ barrier, events }),
      ),
    ]);

    const firstCommit = events.indexOf(`record:commit:${tenantA}`);
    expect(events.slice(0, firstCommit).filter((e) => e.startsWith('read:done:'))).toHaveLength(2);

    expect(store.receipts.size).toBe(1);
    expect(store.inserts).toBe(1);
    expect(store.identicalReplays).toBe(1);
    expect(store.conflicts).toBe(0);

    expect(first.outcome).toBe('substituted');
    expect(second.outcome).toBe('substituted');
    if (first.outcome === 'substituted' && second.outcome === 'substituted') {
      expect([first.replay, second.replay].sort()).toEqual(['identical', 'recorded']);
      expect(first.selected).toEqual(modelC);
      expect(second.selected).toEqual(modelC);
      expect(first.providerFingerprint).toBe(mock);
      expect(second.providerFingerprint).toBe(mock);
      expect(first.rejected).toEqual([
        { reference: modelA, reason: 'not_independent' },
        { reference: modelB, reason: 'unavailable' },
      ]);
      expect(second.rejected).toEqual(first.rejected);
    }

    const stored = store.receipts.get(identityKey(sharedInput))!;
    expect(stored).toEqual({
      tenantId: tenantA,
      runId: 'run-42',
      stage: 'verifier',
      decisionId: 'fallback-1',
      listPin: { id: listId, version: 7 },
      selected: modelC,
      providerFingerprint: mock,
      rejected: [
        { reference: modelA, reason: 'not_independent' },
        { reference: modelB, reason: 'unavailable' },
      ],
    });
  });

  it('replays identically from fresh caller state after a committed record loses its acknowledgement', async () => {
    const store = createContentionStore();
    const initialInput = makeInput({
      blockedModels: [modelA],
      otherReviewerFingerprints: [anthropic],
    });

    const first = await decideRecordedFallbackSubstitution(
      initialInput,
      store.port({ dropAckAfterCommit: true }),
    );
    expect(first).toEqual({ outcome: 'incomplete', reason: 'record_unavailable' });
    expect(store.receipts.size).toBe(1);
    expect(store.inserts).toBe(1);

    const committed = structuredClone(store.receipts.get(identityKey(initialInput))!);
    expect(committed).toEqual({
      tenantId: tenantA,
      runId: 'run-42',
      stage: 'verifier',
      decisionId: 'fallback-1',
      listPin: { id: listId, version: 7 },
      selected: modelC,
      providerFingerprint: mock,
      rejected: [
        { reference: modelA, reason: 'model_blocked' },
        { reference: modelB, reason: 'not_independent' },
      ],
    });

    const freshCallerRetry = await decideRecordedFallbackSubstitution(
      structuredClone(initialInput),
      store.port(),
    );
    expect(freshCallerRetry).toEqual({
      outcome: 'substituted',
      replay: 'identical',
      listPin: { id: listId, version: 7 },
      selected: modelC,
      providerFingerprint: mock,
      rejected: [
        { reference: modelA, reason: 'model_blocked' },
        { reference: modelB, reason: 'not_independent' },
      ],
    });
    expect(store.receipts.size).toBe(1);
    expect(store.inserts).toBe(1);
    expect(store.identicalReplays).toBe(1);
    expect(store.receipts.get(identityKey(initialInput))).toEqual(committed);

    const conflictingRetry = await decideRecordedFallbackSubstitution(
      makeInput({ blockedModels: [], otherReviewerFingerprints: [] }),
      store.port(),
    );
    expect(conflictingRetry).toEqual({ outcome: 'incomplete', reason: 'record_conflict' });
    expect(store.receipts.get(identityKey(initialInput))).toEqual(committed);
  });

  it('detects conflicts when selection and fingerprint match but recorded rejection order or reasons differ', async () => {
    const store = createContentionStore();
    const barrier = createBarrier(2);

    const firstInput = makeInput({
      blockedModels: [modelA],
      otherReviewerFingerprints: [anthropic],
    });
    const secondInput = makeInput({
      otherReviewerFingerprints: [openai, anthropic],
    });

    const [first, second] = await Promise.all([
      decideRecordedFallbackSubstitution(firstInput, store.port({ barrier })),
      decideRecordedFallbackSubstitution(secondInput, store.port({ barrier })),
    ]);

    const winners = [first, second].filter((r) => r.outcome === 'substituted');
    const losers = [first, second].filter((r) => r.outcome === 'incomplete');
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ outcome: 'incomplete', reason: 'record_conflict' }]);
    expect(winners[0]!.selected).toEqual(modelC);
    expect(winners[0]!.providerFingerprint).toBe(mock);
    expect(store.receipts.size).toBe(1);
    expect(store.conflicts).toBe(1);
  });

  it('isolates receipts when another tenant uses the same run, stage, and decision ID', async () => {
    const store = createContentionStore();
    const barrier = createBarrier(2);
    const events: string[] = [];

    const inputA = makeInput({ tenantId: tenantA, otherReviewerFingerprints: [] });
    const inputB = makeInput({ tenantId: tenantB, otherReviewerFingerprints: [openai] });

    const [resultA, resultB] = await Promise.all([
      decideRecordedFallbackSubstitution(inputA, store.port({ barrier, events })),
      decideRecordedFallbackSubstitution(inputB, store.port({ barrier, events })),
    ]);

    const firstCommit = Math.min(
      events.indexOf(`record:commit:${tenantA}`),
      events.indexOf(`record:commit:${tenantB}`),
    );
    expect(events.slice(0, firstCommit).filter((e) => e.startsWith('read:done:'))).toHaveLength(2);

    expect(resultA).toEqual({
      outcome: 'substituted',
      replay: 'recorded',
      listPin: { id: listId, version: 7 },
      selected: modelA,
      providerFingerprint: openai,
      rejected: [],
    });
    expect(resultB).toEqual({
      outcome: 'substituted',
      replay: 'recorded',
      listPin: { id: listId, version: 7 },
      selected: modelB,
      providerFingerprint: anthropic,
      rejected: [{ reference: modelA, reason: 'not_independent' }],
    });

    expect(store.receipts.size).toBe(2);
    expect(store.inserts).toBe(2);
    expect(store.conflicts).toBe(0);

    expect(store.receipts.get(identityKey(inputA))).toMatchObject({
      tenantId: tenantA,
      selected: modelA,
      providerFingerprint: openai,
      rejected: [],
    });
    expect(store.receipts.get(identityKey(inputB))).toMatchObject({
      tenantId: tenantB,
      selected: modelB,
      providerFingerprint: anthropic,
      rejected: [{ reference: modelA, reason: 'not_independent' }],
    });

    const crossTenantConflict = await decideRecordedFallbackSubstitution(
      makeInput({ tenantId: tenantA, otherReviewerFingerprints: [openai] }),
      store.port(),
    );
    expect(crossTenantConflict).toEqual({ outcome: 'incomplete', reason: 'record_conflict' });
    expect(store.receipts.get(identityKey(inputB))).toMatchObject({
      tenantId: tenantB,
      selected: modelB,
      providerFingerprint: anthropic,
    });
  });
});
