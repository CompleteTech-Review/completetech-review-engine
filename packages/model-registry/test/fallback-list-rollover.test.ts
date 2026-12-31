import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { registryProviderFingerprint, type RegistryModelReference } from '@ctr/db';
import { validateFallbackList, type FallbackModelSnapshot } from '../src/fallback-list.js';
import {
  decideRecordedFallbackSubstitution,
  type FallbackDecisionIdentity,
  type FallbackDecisionReceipt,
  type FallbackListRevision,
  type FallbackReceiptPort,
  type RecordedFallbackInput,
  type VersionedFallbackList,
} from '../src/fallback-receipt.js';

const otherReviewerAliasV1: RegistryModelReference = {
  modelId: '11111111-1111-1111-1111-111111111111',
  modelVersion: 1,
};
const otherReviewerAliasV2: RegistryModelReference = {
  modelId: '44444444-4444-4444-4444-444444444444',
  modelVersion: 1,
};
const anthropicCandidate: RegistryModelReference = {
  modelId: '22222222-2222-2222-2222-222222222222',
  modelVersion: 1,
};
const mockCandidate: RegistryModelReference = {
  modelId: '33333333-3333-3333-3333-333333333333',
  modelVersion: 1,
};

const tenantCatalog: readonly RegistryModelReference[] = [
  otherReviewerAliasV1,
  otherReviewerAliasV2,
  anthropicCandidate,
  mockCandidate,
];

const openaiFingerprint = registryProviderFingerprint('openai');
const anthropicFingerprint = registryProviderFingerprint('anthropic');
const mockFingerprint = registryProviderFingerprint('mock');

// Independently supplied reviewer fingerprint matching the registry vendor digest format.
const otherReviewerFingerprint = `sha256:${createHash('sha256')
  .update('ctr-independent-provider/v1:openai')
  .digest('hex')}`;

const tenantA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const tenantB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const listId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const otherListId = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

const revision1: VersionedFallbackList = {
  id: listId,
  version: 1,
  members: [otherReviewerAliasV1, anthropicCandidate, mockCandidate],
};

// Same valid catalog, but introduces a new alias of the other reviewer and
// reverses the eligible independent candidate order (mock before anthropic).
const revision2: VersionedFallbackList = {
  id: listId,
  version: 2,
  members: [otherReviewerAliasV2, mockCandidate, anthropicCandidate],
};

const baseSnapshot: readonly FallbackModelSnapshot[] = [
  {
    reference: otherReviewerAliasV1,
    providerId: 'openai',
    providerFingerprint: openaiFingerprint,
    available: true,
  },
  {
    reference: otherReviewerAliasV2,
    providerId: 'openai',
    providerFingerprint: openaiFingerprint,
    available: true,
  },
  {
    reference: anthropicCandidate,
    providerId: 'anthropic',
    providerFingerprint: anthropicFingerprint,
    available: true,
  },
  {
    reference: mockCandidate,
    providerId: 'mock',
    providerFingerprint: mockFingerprint,
    available: true,
  },
];

function makeInput(overrides: Partial<RecordedFallbackInput> = {}): RecordedFallbackInput {
  return {
    tenantId: tenantA,
    runId: 'run-rollover-1',
    stage: 'verifier',
    decisionId: 'fallback-1',
    listReference: { id: revision1.id, version: revision1.version },
    snapshot: structuredClone(baseSnapshot),
    blockedProviders: [],
    blockedModels: [],
    otherReviewerFingerprints: [otherReviewerFingerprint],
    ...overrides,
  };
}

function identityKey(identity: FallbackDecisionIdentity): string {
  return JSON.stringify([identity.tenantId, identity.runId, identity.stage, identity.decisionId]);
}

function revisionKey(tenantId: string, ref: Readonly<FallbackListRevision>): string {
  return `${tenantId}:${ref.id}:${ref.version}`;
}

function canonicalReceipt(receipt: Readonly<FallbackDecisionReceipt>): string {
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

function cloneList(list: VersionedFallbackList): VersionedFallbackList {
  return {
    id: list.id,
    version: list.version,
    members: list.members.map((member) => ({ ...member })),
  };
}

function createTenantRolloverStore() {
  const revisions = new Map<string, VersionedFallbackList>();
  const latestByTenantList = new Map<string, number>();
  const receipts = new Map<string, FallbackDecisionReceipt>();
  const readLog: Array<{ tenantId: string; reference: Readonly<FallbackListRevision> }> = [];
  let overrideReader:
    | ((
        tenantId: string,
        reference: Readonly<FallbackListRevision>,
      ) => Promise<VersionedFallbackList | null>)
    | undefined;

  function putRevision(tenantId: string, list: VersionedFallbackList) {
    revisions.set(revisionKey(tenantId, list), cloneList(list));
    const latestKey = `${tenantId}:${list.id}`;
    const current = latestByTenantList.get(latestKey) ?? 0;
    if (list.version > current) latestByTenantList.set(latestKey, list.version);
  }

  function removeRevision(tenantId: string, reference: Readonly<FallbackListRevision>) {
    revisions.delete(revisionKey(tenantId, reference));
  }

  const port: FallbackReceiptPort = {
    async readList(tenantId, reference) {
      readLog.push({ tenantId, reference: { ...reference } });
      if (overrideReader) return overrideReader(tenantId, reference);
      const found = revisions.get(revisionKey(tenantId, reference));
      return found ? cloneList(found) : null;
    },
    async compareAndRecord(receipt) {
      const key = identityKey(receipt);
      const existing = receipts.get(key);
      if (!existing) {
        receipts.set(key, structuredClone(receipt));
        return 'recorded';
      }
      return canonicalReceipt(existing) === canonicalReceipt(receipt) ? 'identical' : 'conflict';
    },
  };

  return {
    port,
    receipts,
    readLog,
    putRevision,
    removeRevision,
    getLatestVersion(tenantId: string, id: string) {
      return latestByTenantList.get(`${tenantId}:${id}`);
    },
    setReaderOverride(fn: typeof overrideReader) {
      overrideReader = fn;
    },
    getReceipt(identity: FallbackDecisionIdentity) {
      return receipts.get(identityKey(identity));
    },
  };
}

describe('fallback list revision rollover', () => {
  it('validates both revisions with reversed eligible order and a new alias of the other reviewer', () => {
    const validatedV1 = validateFallbackList(revision1.members, tenantCatalog);
    const validatedV2 = validateFallbackList(revision2.members, tenantCatalog);

    expect(validatedV1).toEqual([otherReviewerAliasV1, anthropicCandidate, mockCandidate]);
    expect(validatedV2).toEqual([otherReviewerAliasV2, mockCandidate, anthropicCandidate]);
    expect(otherReviewerAliasV2.modelId).not.toBe(otherReviewerAliasV1.modelId);
    expect(otherReviewerFingerprint).toBe(openaiFingerprint);
  });

  it('replays a recorded substitution against the original pin after a newer revision becomes latest', async () => {
    const store = createTenantRolloverStore();
    store.putRevision(tenantA, revision1);

    const first = await decideRecordedFallbackSubstitution(makeInput(), store.port);
    expect(first).toEqual({
      outcome: 'substituted',
      replay: 'recorded',
      listPin: { id: listId, version: 1 },
      selected: anthropicCandidate,
      providerFingerprint: anthropicFingerprint,
      rejected: [{ reference: otherReviewerAliasV1, reason: 'not_independent' }],
    });

    // Publish revision 2 as latest while retaining revision 1.
    store.putRevision(tenantA, revision2);
    expect(store.getLatestVersion(tenantA, listId)).toBe(2);

    const replay = await decideRecordedFallbackSubstitution(makeInput(), store.port);
    expect(replay).toEqual({
      outcome: 'substituted',
      replay: 'identical',
      listPin: { id: listId, version: 1 },
      selected: anthropicCandidate,
      providerFingerprint: anthropicFingerprint,
      rejected: [{ reference: otherReviewerAliasV1, reason: 'not_independent' }],
    });
    expect(store.receipts.size).toBe(1);
    expect(store.getReceipt(makeInput())).toMatchObject({
      listPin: { id: listId, version: 1 },
      selected: anthropicCandidate,
      providerFingerprint: anthropicFingerprint,
      rejected: [{ reference: otherReviewerAliasV1, reason: 'not_independent' }],
    });
  });

  it('refuses a reader that returns the wrong revision or list id without recording', async () => {
    const store = createTenantRolloverStore();
    store.putRevision(tenantA, revision1);
    store.putRevision(tenantA, revision2);

    // Reader erroneously returns latest revision 2 when pinned to revision 1.
    store.setReaderOverride(async () => cloneList(revision2));
    const wrongVersion = await decideRecordedFallbackSubstitution(makeInput(), store.port);
    expect(wrongVersion).toEqual({
      outcome: 'incomplete',
      reason: 'list_revision_mismatch',
    });
    expect(store.receipts.size).toBe(0);

    // Reader returns a different list id with matching version number.
    store.setReaderOverride(async () => ({
      ...cloneList(revision1),
      id: otherListId,
    }));
    const wrongId = await decideRecordedFallbackSubstitution(makeInput(), store.port);
    expect(wrongId).toEqual({
      outcome: 'incomplete',
      reason: 'list_revision_mismatch',
    });
    expect(store.receipts.size).toBe(0);
  });

  it('reports conflict when the same decision identity attempts a different selection', async () => {
    const store = createTenantRolloverStore();
    store.putRevision(tenantA, revision1);
    store.putRevision(tenantA, revision2);

    const recorded = await decideRecordedFallbackSubstitution(makeInput(), store.port);
    expect(recorded).toMatchObject({ outcome: 'substituted', replay: 'recorded' });

    // Same decision identity retargeted to revision 2 (would select mock and reject alias v2).
    const conflictByRevision = await decideRecordedFallbackSubstitution(
      makeInput({ listReference: { id: revision2.id, version: revision2.version } }),
      store.port,
    );
    expect(conflictByRevision).toEqual({
      outcome: 'incomplete',
      reason: 'record_conflict',
    });

    // Same decision identity and pin, but changed policy blocking the original winner.
    const conflictByPolicy = await decideRecordedFallbackSubstitution(
      makeInput({ blockedModels: [anthropicCandidate] }),
      store.port,
    );
    expect(conflictByPolicy).toEqual({
      outcome: 'incomplete',
      reason: 'record_conflict',
    });

    expect(store.receipts.size).toBe(1);
    expect(store.getReceipt(makeInput())).toMatchObject({
      listPin: { id: listId, version: 1 },
      selected: anthropicCandidate,
      providerFingerprint: anthropicFingerprint,
      rejected: [{ reference: otherReviewerAliasV1, reason: 'not_independent' }],
    });
  });

  it('allows a fresh decision on revision 2 to select only an eligible independent candidate and stores rejection reasons', async () => {
    const store = createTenantRolloverStore();
    store.putRevision(tenantA, revision1);
    store.putRevision(tenantA, revision2);

    await decideRecordedFallbackSubstitution(makeInput(), store.port);

    // Fresh decision pinned to revision 2 rejects the new alias of the other reviewer
    // and chooses mockCandidate first because eligible order is reversed.
    const freshInput = makeInput({
      decisionId: 'fallback-2',
      listReference: { id: revision2.id, version: revision2.version },
    });
    const fresh = await decideRecordedFallbackSubstitution(freshInput, store.port);
    expect(fresh).toEqual({
      outcome: 'substituted',
      replay: 'recorded',
      listPin: { id: listId, version: 2 },
      selected: mockCandidate,
      providerFingerprint: mockFingerprint,
      rejected: [{ reference: otherReviewerAliasV2, reason: 'not_independent' }],
    });

    // Fresh decision where mockCandidate is blocked falls through to anthropicCandidate.
    const blockedFirstInput = makeInput({
      decisionId: 'fallback-3',
      listReference: { id: revision2.id, version: revision2.version },
      blockedModels: [mockCandidate],
    });
    const blockedFirst = await decideRecordedFallbackSubstitution(blockedFirstInput, store.port);
    expect(blockedFirst).toEqual({
      outcome: 'substituted',
      replay: 'recorded',
      listPin: { id: listId, version: 2 },
      selected: anthropicCandidate,
      providerFingerprint: anthropicFingerprint,
      rejected: [
        { reference: otherReviewerAliasV2, reason: 'not_independent' },
        { reference: mockCandidate, reason: 'model_blocked' },
      ],
    });

    // Fresh decision where no independent candidate remains returns incomplete without storing.
    const exhaustedInput = makeInput({
      decisionId: 'fallback-4',
      listReference: { id: revision2.id, version: revision2.version },
      blockedModels: [mockCandidate, anthropicCandidate],
    });
    const exhausted = await decideRecordedFallbackSubstitution(exhaustedInput, store.port);
    expect(exhausted).toEqual({
      outcome: 'incomplete',
      reason: 'no_candidate',
      rejected: [
        { reference: otherReviewerAliasV2, reason: 'not_independent' },
        { reference: mockCandidate, reason: 'model_blocked' },
        { reference: anthropicCandidate, reason: 'model_blocked' },
      ],
    });

    expect(store.receipts.size).toBe(3);
    expect(store.getReceipt(exhaustedInput)).toBeUndefined();
    expect(store.getReceipt(freshInput)?.rejected).toEqual([
      { reference: otherReviewerAliasV2, reason: 'not_independent' },
    ]);
    expect(store.getReceipt(blockedFirstInput)?.rejected).toEqual([
      { reference: otherReviewerAliasV2, reason: 'not_independent' },
      { reference: mockCandidate, reason: 'model_blocked' },
    ]);
  });

  it('never falls through to the latest list when the pinned revision is unavailable', async () => {
    const store = createTenantRolloverStore();
    store.putRevision(tenantA, revision1);
    store.putRevision(tenantA, revision2);

    // Record against revision 1 while it is available.
    await decideRecordedFallbackSubstitution(makeInput(), store.port);
    store.readLog.length = 0;

    // Remove revision 1 so only revision 2 remains in the store.
    store.removeRevision(tenantA, { id: listId, version: 1 });
    expect(store.getLatestVersion(tenantA, listId)).toBe(2);

    const replayUnavailable = await decideRecordedFallbackSubstitution(makeInput(), store.port);
    expect(replayUnavailable).toEqual({
      outcome: 'incomplete',
      reason: 'list_unavailable',
    });

    const freshUnavailable = await decideRecordedFallbackSubstitution(
      makeInput({ decisionId: 'fallback-unavailable' }),
      store.port,
    );
    expect(freshUnavailable).toEqual({
      outcome: 'incomplete',
      reason: 'list_unavailable',
    });

    // Only the pinned revision 1 was ever requested; version 2 was never read.
    expect(store.readLog).toEqual([
      { tenantId: tenantA, reference: { id: listId, version: 1 } },
      { tenantId: tenantA, reference: { id: listId, version: 1 } },
    ]);
    expect(store.receipts.size).toBe(1);
  });

  it('scopes retained revisions and recorded receipts strictly per tenant', async () => {
    const store = createTenantRolloverStore();
    store.putRevision(tenantA, revision1);
    store.putRevision(tenantB, revision2);

    const tenantAResult = await decideRecordedFallbackSubstitution(makeInput(), store.port);
    expect(tenantAResult).toMatchObject({
      outcome: 'substituted',
      replay: 'recorded',
      listPin: { id: listId, version: 1 },
      selected: anthropicCandidate,
    });

    // Tenant B cannot read Tenant A's revision 1.
    const crossTenantRead = await decideRecordedFallbackSubstitution(
      makeInput({ tenantId: tenantB, listReference: { id: listId, version: 1 } }),
      store.port,
    );
    expect(crossTenantRead).toEqual({
      outcome: 'incomplete',
      reason: 'list_unavailable',
    });

    // Tenant B records independently under the same runId, stage, and decisionId using revision 2.
    const tenantBResult = await decideRecordedFallbackSubstitution(
      makeInput({ tenantId: tenantB, listReference: { id: listId, version: 2 } }),
      store.port,
    );
    expect(tenantBResult).toEqual({
      outcome: 'substituted',
      replay: 'recorded',
      listPin: { id: listId, version: 2 },
      selected: mockCandidate,
      providerFingerprint: mockFingerprint,
      rejected: [{ reference: otherReviewerAliasV2, reason: 'not_independent' }],
    });

    expect(store.receipts.size).toBe(2);
    expect(store.getReceipt(makeInput())).toMatchObject({
      tenantId: tenantA,
      listPin: { id: listId, version: 1 },
      selected: anthropicCandidate,
    });
    expect(store.getReceipt(makeInput({ tenantId: tenantB }))).toMatchObject({
      tenantId: tenantB,
      listPin: { id: listId, version: 2 },
      selected: mockCandidate,
    });
  });
});
