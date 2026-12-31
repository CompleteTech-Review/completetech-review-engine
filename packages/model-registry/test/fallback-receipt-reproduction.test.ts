import { describe, expect, it } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import {
  reproduceFallbackDecision,
  type FallbackReceiptReproductionInput,
} from '../src/fallback-receipt-reproduction.js';
import type { FallbackDecisionReceipt, VersionedFallbackList } from '../src/fallback-receipt.js';

const a = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const b = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
const c = { modelId: '33333333-3333-3333-3333-333333333333', modelVersion: 1 };
const openai = registryProviderFingerprint('openai');
const anthropic = registryProviderFingerprint('anthropic');
const list: VersionedFallbackList = {
  id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  version: 4,
  members: [a, b],
};
const receipt: FallbackDecisionReceipt = {
  tenantId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  runId: 'run-17',
  stage: 'reviewer-2',
  decisionId: 'fallback-3',
  listPin: { id: list.id, version: list.version },
  selected: b,
  providerFingerprint: anthropic,
  rejected: [{ reference: a, reason: 'unavailable' }],
};
const base: FallbackReceiptReproductionInput = {
  expectedIdentity: {
    tenantId: receipt.tenantId,
    runId: receipt.runId,
    stage: receipt.stage,
    decisionId: receipt.decisionId,
  },
  receipt,
  snapshot: [
    { reference: a, providerId: 'openai', providerFingerprint: openai, available: false },
    { reference: b, providerId: 'anthropic', providerFingerprint: anthropic, available: true },
    { reference: c, providerId: 'openai', providerFingerprint: openai, available: false },
  ],
  blockedProviders: [],
  blockedModels: [],
  otherReviewerFingerprints: [],
};

describe('fallback receipt reproduction', () => {
  it('reproduces a matching receipt from its exact historical inputs', async () => {
    await expect(
      reproduceFallbackDecision(base, {
        async readList(tenantId, reference) {
          expect(tenantId).toBe(receipt.tenantId);
          expect(reference).toEqual(receipt.listPin);
          return list;
        },
      }),
    ).resolves.toEqual({ outcome: 'reproduced' });
  });

  it('distinguishes an unavailable historical list revision', async () => {
    await expect(
      reproduceFallbackDecision(base, {
        async readList() {
          return null;
        },
      }),
    ).resolves.toEqual({ outcome: 'unavailable_revision' });
  });

  it('reports altered rejection reasons as a contradictory decision', async () => {
    const altered = {
      ...base,
      receipt: { ...receipt, rejected: [{ reference: a, reason: 'not_independent' as const }] },
    };
    await expect(
      reproduceFallbackDecision(altered, {
        async readList() {
          return list;
        },
      }),
    ).resolves.toEqual({ outcome: 'contradictory_decision' });
  });

  it('detects reordered historical candidates even when the same model would be selected', async () => {
    const reordered = { ...list, members: [b, a] };
    await expect(
      reproduceFallbackDecision(base, {
        async readList() {
          return reordered;
        },
      }),
    ).resolves.toEqual({ outcome: 'contradictory_decision' });
  });

  it('detects a newly available primary in a different snapshot', async () => {
    const newerSnapshot = base.snapshot.map((item) =>
      item.reference.modelId === a.modelId ? { ...item, available: true } : item,
    );
    await expect(
      reproduceFallbackDecision(
        { ...base, snapshot: newerSnapshot },
        {
          async readList() {
            return list;
          },
        },
      ),
    ).resolves.toEqual({ outcome: 'contradictory_decision' });
  });

  it('checks every identity field, including stage, before comparing the decision', async () => {
    await expect(
      reproduceFallbackDecision(
        {
          ...base,
          expectedIdentity: { ...base.expectedIdentity, stage: 'different-stage' },
        },
        {
          async readList() {
            return list;
          },
        },
      ),
    ).resolves.toEqual({ outcome: 'contradictory_decision' });
  });
});
