import { describe, expect, it } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import {
  decideRecordedFallbackSubstitution,
  type FallbackDecisionReceipt,
  type RecordedFallbackInput,
} from '../src/fallback-receipt.js';
import { reproduceFallbackDecision } from '../src/fallback-receipt-reproduction.js';

const a = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const b = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
const list = {
  id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  version: 4,
  members: [a, b],
};
const tenantId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const openai = registryProviderFingerprint('openai');
const anthropic = registryProviderFingerprint('anthropic');
const input: RecordedFallbackInput = {
  tenantId,
  runId: 'run-17',
  stage: 'reviewer-2',
  decisionId: 'fallback-3',
  listReference: { id: list.id, version: list.version },
  snapshot: [
    { reference: a, providerId: 'openai', providerFingerprint: openai, available: true },
    { reference: b, providerId: 'anthropic', providerFingerprint: anthropic, available: true },
  ],
  blockedProviders: [],
  blockedModels: [],
  otherReviewerFingerprints: [openai],
};

describe('fallback record identity capture', () => {
  it('captures changing identity and pin getters once and reproduces the recorded decision', async () => {
    const reads = new Map<string, number>();
    const changing = (key: string, first: string, later: string) => () => {
      const count = (reads.get(key) ?? 0) + 1;
      reads.set(key, count);
      return count === 1 ? first : later;
    };
    const listReference = {
      id: list.id,
      get version() {
        const count = (reads.get('version') ?? 0) + 1;
        reads.set('version', count);
        return count === 1 ? list.version : 99;
      },
    };
    const changingInput = {
      get tenantId() {
        return changing('tenantId', tenantId, 'cccccccc-cccc-cccc-cccc-cccccccccccc')();
      },
      get runId() {
        return changing('runId', input.runId, 'changed-run')();
      },
      get stage() {
        return changing('stage', input.stage, 'changed-stage')();
      },
      get decisionId() {
        return changing('decisionId', input.decisionId, 'changed-decision')();
      },
      listReference,
      snapshot: input.snapshot,
      blockedProviders: input.blockedProviders,
      blockedModels: input.blockedModels,
      otherReviewerFingerprints: input.otherReviewerFingerprints,
    } as unknown as RecordedFallbackInput;

    let saved: FallbackDecisionReceipt | undefined;
    const result = await decideRecordedFallbackSubstitution(changingInput, {
      async readList(readTenant, reference) {
        expect(readTenant).toBe(tenantId);
        expect(reference).toEqual({ id: list.id, version: list.version });
        return list;
      },
      async compareAndRecord(receipt) {
        saved = structuredClone(receipt);
        return 'recorded';
      },
    });

    expect(reads).toEqual(
      new Map([
        ['tenantId', 1],
        ['runId', 1],
        ['stage', 1],
        ['decisionId', 1],
        ['version', 1],
      ]),
    );
    expect(result).toMatchObject({
      outcome: 'substituted',
      selected: b,
      replay: 'recorded',
      rejected: [{ reference: a, reason: 'not_independent' }],
      listPin: { id: list.id, version: list.version },
    });
    expect(saved).toMatchObject({
      tenantId,
      runId: input.runId,
      stage: input.stage,
      decisionId: input.decisionId,
    });

    await expect(
      reproduceFallbackDecision(
        {
          expectedIdentity: {
            tenantId: saved!.tenantId,
            runId: saved!.runId,
            stage: saved!.stage,
            decisionId: saved!.decisionId,
          },
          receipt: saved!,
          snapshot: input.snapshot,
          blockedProviders: input.blockedProviders,
          blockedModels: input.blockedModels,
          otherReviewerFingerprints: input.otherReviewerFingerprints,
        },
        {
          async readList(readTenant, reference) {
            expect(readTenant).toBe(tenantId);
            expect(reference).toEqual({ id: list.id, version: list.version });
            return list;
          },
        },
      ),
    ).resolves.toEqual({ outcome: 'reproduced' });
  });

  it('returns incomplete without touching either port when identity capture throws', async () => {
    let portCalls = 0;
    const throwingInput = {
      ...input,
      get stage() {
        throw new Error('stage unavailable');
      },
    } as unknown as RecordedFallbackInput;
    await expect(
      decideRecordedFallbackSubstitution(throwingInput, {
        async readList() {
          portCalls++;
          return list;
        },
        async compareAndRecord() {
          portCalls++;
          return 'recorded';
        },
      }),
    ).resolves.toEqual({ outcome: 'incomplete', reason: 'invalid_input' });
    expect(portCalls).toBe(0);
  });
});
