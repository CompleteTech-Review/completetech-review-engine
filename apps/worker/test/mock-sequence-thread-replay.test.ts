import { describe, expect, it } from 'vitest';
import type { ReviewInput } from '@ctr/review';
import { executeMockStageSequence } from '../src/mock-stage.js';

const headSha = 'a'.repeat(40);
const base: ReviewInput = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  repository: 'synthetic/mock-sequence-replay',
  pullRequestNumber: 17,
  headSha,
  files: [
    { path: 'src/clean.ts', content: 'export const answer = 42;\n' },
    { path: 'src/clean.test.ts', content: '' },
  ],
};

function assertObservedEvidence(
  result: Awaited<ReturnType<typeof executeMockStageSequence>>,
  input: ReviewInput,
) {
  expect(result).toMatchObject({ executionStatus: 'completed', headSha: input.headSha });
  expect(result.evidence.result).toMatchObject({
    tenantId: input.tenantId,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    headSha: input.headSha,
    execution: { status: 'completed' },
  });
  expect(result.evidence.publication).toMatchObject({
    dryRun: true,
    runId: result.evidence.result?.runId,
    headSha: input.headSha,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    writes: [],
  });
  expect(result.evidence.observations?.map(({ finding }) => finding)).toEqual(
    result.evidence.result?.findings,
  );
  for (const observation of result.evidence.observations ?? []) {
    expect(observation.evidence.length).toBeGreaterThan(0);
    for (const evidence of observation.evidence) {
      expect(evidence.observedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
      expect(evidence.record.source).toMatch(/^(static_tool|model)$/);
    }
  }
}

describe('observed mock sequence with bounded worker threads', () => {
  it('returns final observed evidence for a clean review', async () => {
    const result = await executeMockStageSequence(base, 30_000, new AbortController().signal, true);

    assertObservedEvidence(result, base);
    expect(result.decision).toBe('non_blocking');
    expect(result.evidence.result?.findings).toEqual([]);
    expect(result.evidence.observations).toEqual([]);
  }, 45_000);

  it('returns attributed observed evidence and the blocking publication for a blocking review', async () => {
    const input: ReviewInput = {
      ...base,
      files: [{ path: 'src/index.ts', content: 'export const run = (x: string) => eval(x);\n' }],
      mandatoryTools: [{ tool: 'tests', required: true, status: 'failed' }],
      failureMode: 'fail_closed_for_mandatory',
    };
    const result = await executeMockStageSequence(
      input,
      30_000,
      new AbortController().signal,
      true,
    );

    assertObservedEvidence(result, input);
    expect(result.decision).toBe('blocking');
    expect(result.evidence.result?.findings.length).toBeGreaterThan(0);
    expect(result.evidence.observations?.length).toBe(result.evidence.result?.findings.length);
    expect(result.evidence.publication?.summary).toMatchObject({
      headSha: input.headSha,
      decisionOutcome: 'blocking',
      blocking: true,
    });
  }, 45_000);

  it('keeps unobserved execution to the fixed single stage', async () => {
    const result = await executeMockStageSequence(
      base,
      30_000,
      new AbortController().signal,
      false,
    );

    expect(result).toMatchObject({
      executionStatus: 'completed',
      decision: 'non_blocking',
      headSha,
    });
    expect(result.evidence.publication).toMatchObject({ dryRun: true, headSha, writes: [] });
    expect(result.evidence).not.toHaveProperty('observations');
  }, 45_000);

  it('returns no passing evidence for malformed input', async () => {
    const malformed = { ...base, files: undefined } as unknown as ReviewInput;
    const result = await executeMockStageSequence(
      malformed,
      30_000,
      new AbortController().signal,
      true,
    );

    expect(result).toMatchObject({ executionStatus: 'failed', decision: 'incomplete' });
    expect(result.evidence.publication).toBeUndefined();
    expect(result.evidence.observations).toBeUndefined();
  }, 45_000);

  it('returns no passing evidence when the sequence is already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await executeMockStageSequence(base, 30_000, controller.signal, true);

    expect(result).toMatchObject({ executionStatus: 'cancelled', decision: 'incomplete', headSha });
    expect(result.evidence.publication).toBeUndefined();
    expect(result.evidence.observations).toBeUndefined();
  }, 45_000);
});
