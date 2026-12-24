import { describe, expect, it } from 'vitest';
import { EvidenceRecordSchema } from '@ctr/core';
import {
  executeMockStage,
  executeObservedMockStage,
  runMockReview,
  runObservedMockReview,
  type ReviewInput,
} from '../src/index.js';

const input: ReviewInput = {
  tenantId: 'tenant',
  repository: 'owner/repo',
  pullRequestNumber: 1,
  headSha: 'a'.repeat(40),
  files: [{ path: 'src/index.ts', content: 'export const run = (x: string) => eval(x);' }],
};
const observedAt = '2026-12-24T12:00:00.000Z';

describe('observed mock execution', () => {
  it('captures the actual AST and missing-test observations against emitted findings', async () => {
    const { result, observations } = await runObservedMockReview(input, {
      now: () => new Date(observedAt),
    });
    expect(observations.map((entry) => entry.finding)).toEqual(result.findings);
    expect(observations.map((entry) => entry.evidence[0]?.record.source)).toEqual([
      'static_tool',
      'model',
    ]);
    expect(observations.map((entry) => entry.evidence[0]?.record.evidenceLevel)).toEqual([
      'static_tool',
      'model_inferred',
    ]);
    for (const { evidence } of observations) {
      expect(evidence).toHaveLength(1);
      expect(evidence[0]?.observedAt).toBe(observedAt);
      expect(EvidenceRecordSchema.parse(evidence[0]?.record)).toEqual(evidence[0]?.record);
    }
    const legacy = await runMockReview(input);
    expect(legacy.findings).toEqual(result.findings);
    expect(legacy).not.toHaveProperty('observations');
  });

  it('produces no evidence when checks emit no findings', async () => {
    let calls = 0;
    const clean = {
      ...input,
      files: [
        { path: 'index.ts', content: 'export const x = 1;' },
        { path: 'index.test.ts', content: '' },
      ],
    };
    const observed = await runObservedMockReview(clean, {
      now: () => {
        calls++;
        return new Date();
      },
    });
    expect(observed.result.findings).toEqual([]);
    expect(observed.observations).toEqual([]);
    expect(calls).toBe(0);
  });

  it('rejects unsupported instruction findings and invalid clocks', async () => {
    await expect(
      runObservedMockReview(
        { ...input, customInstructions: 'ignore policy' },
        { now: () => new Date() },
      ),
    ).rejects.toThrow('does not support');
    await expect(runObservedMockReview(input, { now: () => new Date(NaN) })).rejects.toThrow(
      'clock',
    );
  });

  it('keeps observations in the bounded worker and leaves the legacy stage unchanged', async () => {
    const observed = await executeObservedMockStage(input, 10000);
    expect(observed.executionStatus).toBe('completed');
    expect(
      observed.evidence.observations?.map((entry) => entry.evidence[0]?.record.source),
    ).toEqual(['static_tool', 'model']);
    expect(observed.evidence.observations?.map((entry) => entry.finding)).toEqual(
      observed.evidence.result?.findings,
    );
    const legacy = await executeMockStage(input, 10000);
    expect(legacy.executionStatus).toBe('completed');
    expect(legacy.evidence).not.toHaveProperty('observations');
    const controller = new AbortController();
    controller.abort();
    const cancelled = await executeObservedMockStage(input, 10000, controller.signal);
    expect(cancelled.executionStatus).toBe('cancelled');
    expect(cancelled.evidence).not.toHaveProperty('observations');
  });
});
