import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockStageResult, ReviewInput } from '@ctr/review';

const stages = vi.hoisted(() => ({ fixed: vi.fn(), observed: vi.fn() }));

vi.mock('@ctr/review', () => ({
  executeMockStage: stages.fixed,
  executeObservedMockStage: stages.observed,
}));

import { executeMockStageSequence } from '../src/mock-stage.js';

const input = {
  tenantId: 'tenant-a',
  repository: 'owner/repo',
  pullRequestNumber: 7,
  headSha: 'a'.repeat(40),
} as ReviewInput;

function result(
  overrides: {
    headSha?: string;
    decision?: 'blocking' | 'non_blocking';
    embeddedDecision?: 'blocking' | 'non_blocking';
    runId?: string;
    observations?: readonly unknown[];
  } = {},
): MockStageResult {
  const headSha = overrides.headSha ?? input.headSha;
  const decision = overrides.decision ?? 'non_blocking';
  const embeddedDecision = overrides.embeddedDecision ?? decision;
  const runId = overrides.runId ?? 'same-run';
  return {
    executionStatus: 'completed',
    decision,
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      result: {
        tenantId: input.tenantId,
        repository: input.repository,
        pullRequestNumber: input.pullRequestNumber,
        headSha,
        runId,
        decision: { outcome: embeddedDecision, blocking: embeddedDecision === 'blocking' },
      },
      publication: { marker: 'second-stage-publication' },
      ...(overrides.observations ? { observations: overrides.observations } : {}),
    },
  } as unknown as MockStageResult;
}

describe('mock sequence result agreement', () => {
  beforeEach(() => {
    stages.fixed.mockReset();
    stages.observed.mockReset();
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['switched head', { headSha: 'b'.repeat(40) }],
    ['switched review identity', { runId: 'different-run' }],
    ['conflicting decision', { decision: 'blocking' as const }],
    ['internally contradictory decision', { embeddedDecision: 'blocking' as const }],
  ])('fails closed when the second stage has a %s', async (_name, secondOverrides) => {
    stages.fixed.mockResolvedValue(result());
    stages.observed.mockResolvedValue(result(secondOverrides));

    const actual = await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(actual).toMatchObject({
      executionStatus: 'failed',
      decision: 'incomplete',
      headSha: input.headSha,
      evidence: { reason: 'execution_failed' },
    });
    expect(actual.evidence.publication).toBeUndefined();
    expect(actual.evidence.observations).toBeUndefined();
  });

  it('returns matching blocking evidence and keeps second-stage observations', async () => {
    const observations = [{ source: 'second-stage' }];
    const first = result({ decision: 'blocking' });
    const second = result({ decision: 'blocking', observations });
    stages.fixed.mockResolvedValue(first);
    stages.observed.mockResolvedValue(second);

    const actual = await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(actual).toBe(second);
    expect(actual.decision).toBe('blocking');
    expect(actual.evidence.publication).toEqual({ marker: 'second-stage-publication' });
    expect(actual.evidence.observations).toBe(observations);
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
  });

  it('gives cancellation precedence over a late inconsistent completion', async () => {
    const controller = new AbortController();
    stages.fixed.mockResolvedValue(result());
    stages.observed.mockImplementation(async () => {
      controller.abort();
      return result({ headSha: 'b'.repeat(40), decision: 'blocking' });
    });

    const actual = await executeMockStageSequence(input, 1_000, controller.signal, true);

    expect(actual).toMatchObject({
      executionStatus: 'cancelled',
      decision: 'incomplete',
      evidence: { reason: 'cancelled' },
    });
    expect(actual.evidence.publication).toBeUndefined();
  });
});
