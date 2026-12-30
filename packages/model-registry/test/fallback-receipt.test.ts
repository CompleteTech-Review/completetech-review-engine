import { describe, expect, it } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import {
  decideRecordedFallbackSubstitution,
  type FallbackDecisionReceipt,
} from '../src/fallback-receipt.js';

const a = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const b = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
const openai = registryProviderFingerprint('openai');
const anthropic = registryProviderFingerprint('anthropic');
const list = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', version: 4, members: [a, b] };
const base = {
  tenantId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  runId: 'run-17',
  stage: 'reviewer-2',
  decisionId: 'fallback-3',
  listReference: { id: list.id, version: list.version },
  snapshot: [
    { reference: a, providerId: 'openai' as const, providerFingerprint: openai, available: true },
    {
      reference: b,
      providerId: 'anthropic' as const,
      providerFingerprint: anthropic,
      available: true,
    },
  ],
  blockedProviders: [] as ('mock' | 'openai' | 'anthropic')[],
  blockedModels: [] as (typeof a)[],
  otherReviewerFingerprints: [openai],
};

function fixture() {
  let stored: FallbackDecisionReceipt | undefined;
  let readFailure = false;
  let recordFailure = false;
  return {
    setReadFailure(value: boolean) {
      readFailure = value;
    },
    setRecordFailure(value: boolean) {
      recordFailure = value;
    },
    get stored() {
      return stored;
    },
    async run(input = base) {
      return decideRecordedFallbackSubstitution(input, {
        async readList(tenantId, reference) {
          if (readFailure) throw new Error('offline');
          expect(tenantId).toBe(base.tenantId);
          return reference.version === list.version
            ? list
            : { ...list, version: reference.version + 1 };
        },
        async compareAndRecord(receipt) {
          if (recordFailure) throw new Error('offline');
          if (!stored) {
            stored = receipt;
            return 'recorded';
          }
          return JSON.stringify(stored) === JSON.stringify(receipt) ? 'identical' : 'conflict';
        },
      });
    },
  };
}

describe('recorded fallback substitution', () => {
  it('records the selected reference, fingerprint, rejected candidates and version pin before returning it', async () => {
    const f = fixture();
    await expect(f.run()).resolves.toMatchObject({
      outcome: 'substituted',
      selected: b,
      providerFingerprint: anthropic,
      listPin: { id: list.id, version: list.version },
      rejected: [{ reference: a, reason: 'not_independent' }],
    });
    expect(f.stored).toMatchObject({ selected: b, providerFingerprint: anthropic });
  });

  it('accepts identical retries and makes a changed choice under one identity incomplete', async () => {
    const f = fixture();
    await f.run();
    await expect(f.run()).resolves.toMatchObject({ outcome: 'substituted', replay: 'identical' });
    await expect(f.run({ ...base, otherReviewerFingerprints: [] })).resolves.toEqual({
      outcome: 'incomplete',
      reason: 'record_conflict',
    });
  });

  it('returns incomplete when recording is unavailable', async () => {
    const f = fixture();
    f.setRecordFailure(true);
    await expect(f.run()).resolves.toEqual({ outcome: 'incomplete', reason: 'record_unavailable' });
  });

  it('returns incomplete for an unavailable list and revision drift', async () => {
    const f = fixture();
    f.setReadFailure(true);
    await expect(f.run()).resolves.toEqual({ outcome: 'incomplete', reason: 'list_unavailable' });
    f.setReadFailure(false);
    await expect(
      f.run({ ...base, listReference: { ...base.listReference, version: 5 } }),
    ).resolves.toEqual({
      outcome: 'incomplete',
      reason: 'list_revision_mismatch',
    });
  });

  it('returns incomplete when no candidate is eligible, including a blocked first choice', async () => {
    const f = fixture();
    await expect(f.run({ ...base, blockedModels: [a, b] })).resolves.toMatchObject({
      outcome: 'incomplete',
      reason: 'no_candidate',
      rejected: [
        { reference: a, reason: 'model_blocked' },
        { reference: b, reason: 'model_blocked' },
      ],
    });
  });

  it('preserves list member order and rejects an invalid revision before recording', async () => {
    const f = fixture();
    await f.run({ ...base, otherReviewerFingerprints: [] });
    expect(f.stored?.selected).toEqual(a);
    const g = fixture();
    await expect(
      g.run({ ...base, listReference: { id: list.id, version: 5 } }),
    ).resolves.toMatchObject({
      outcome: 'incomplete',
      reason: 'list_revision_mismatch',
    });
    expect(g.stored).toBeUndefined();
  });

  it('uses a frozen snapshot of identity, list pin, and policy while the list read is pending', async () => {
    let release!: (value: typeof list) => void;
    const pendingList = new Promise<typeof list>((resolve) => {
      release = resolve;
    });
    let readTenant: string | undefined;
    let readReference: { id: string; version: number } | undefined;
    let receipt: FallbackDecisionReceipt | undefined;
    const input = structuredClone(base);
    const result = decideRecordedFallbackSubstitution(input, {
      async readList(tenantId, reference) {
        readTenant = tenantId;
        readReference = reference;
        return pendingList;
      },
      async compareAndRecord(value) {
        receipt = value;
        return 'recorded';
      },
    });

    input.tenantId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    input.runId = 'changed-run';
    input.stage = 'changed-stage';
    input.decisionId = 'changed-decision';
    input.listReference.version = 99;
    input.snapshot[1]!.available = false;
    input.blockedProviders.push('anthropic');
    input.blockedModels.push(b);
    input.otherReviewerFingerprints.splice(0, 1);
    release(list);

    await expect(result).resolves.toMatchObject({
      outcome: 'substituted',
      selected: b,
      replay: 'recorded',
      listPin: { id: list.id, version: list.version },
    });
    expect(readTenant).toBe(base.tenantId);
    expect(readReference).toEqual(base.listReference);
    expect(receipt).toMatchObject({
      tenantId: base.tenantId,
      runId: base.runId,
      stage: base.stage,
      decisionId: base.decisionId,
      listPin: base.listReference,
      selected: b,
    });
  });
});
