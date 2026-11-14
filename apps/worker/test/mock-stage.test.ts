import { describe, expect, it } from 'vitest';
import type { ReviewInput } from '@ctr/review';
import { executeMockStage } from '../src/mock-stage.js';

const input: ReviewInput = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  repository: 'CompleteTech-Review/sandbox',
  pullRequestNumber: 7,
  headSha: 'a'.repeat(40),
  files: [
    { path: 'src/safe.ts', content: 'export const answer = 42;\n' },
    { path: 'src/safe.test.ts', content: 'export const tested = true;\n' },
  ],
};

describe('fixed offline mock stage using the actual pipeline worker', () => {
  it('returns completed execution and sanitized dry-run evidence for a clean input', async () => {
    const result = await executeMockStage(input, 10000);
    expect(result.executionStatus).toBe('completed');
    expect(result.headSha).toBe(input.headSha);
    expect(result.decision).toBe('non_blocking');
    expect(result.evidence.model).toBe('ctr-mock/heuristic-v1');
    expect(result.evidence.result).toMatchObject({
      tenantId: input.tenantId,
      headSha: input.headSha,
      execution: { status: 'completed' },
      findings: [],
    });
    expect(result.evidence.publication).toMatchObject({
      dryRun: true,
      writes: [],
      headSha: input.headSha,
      summary: { checkConclusion: 'success', completion: 'complete' },
    });
  }, 15000);

  it('keeps a substantive blocking decision distinct from execution failure', async () => {
    const result = await executeMockStage(
      {
        ...input,
        files: [
          {
            path: 'src/unsafe.ts',
            content: 'export const run = (input: string) => eval(input);\n',
          },
        ],
      },
      10000,
    );
    expect(result.executionStatus).toBe('completed');
    expect(result.decision).toBe('blocking');
    expect(result.evidence.result?.findings.some((finding) => finding.severity === 'blocker')).toBe(
      true,
    );
    expect(result.evidence.publication?.summary.checkConclusion).toBe('failure');
  }, 15000);

  it('never passes failed required work under fail_open', async () => {
    const result = await executeMockStage(
      { ...input, failureMode: 'fail_open', mandatoryTools: [{ tool: 'tests', status: 'failed' }] },
      10000,
    );
    expect(result.executionStatus).toBe('completed');
    expect(result.decision).not.toBe('non_blocking');
    expect(result.evidence.publication?.summary.checkConclusion).toBe('failure');
    expect(result.evidence.publication?.effectiveFailureMode).toBe('fail_closed');
  }, 15000);

  it('reports malformed fulltext input as failed and carries no result or publication', async () => {
    const result = await executeMockStage(
      { ...input, files: [{ path: 'x.ts' }] } as unknown as ReviewInput,
      10000,
    );
    expect(result).toMatchObject({
      executionStatus: 'failed',
      decision: 'incomplete',
      evidence: { model: 'ctr-mock/heuristic-v1', reason: 'execution_failed' },
    });
    expect(result.evidence.result).toBeUndefined();
    expect(result.evidence.publication).toBeUndefined();
  }, 15000);

  it('times out the owned worker without releasing a late completion', async () => {
    // One millisecond expires before module loading and the actual pipeline can finish.
    const result = await executeMockStage(input, 1);
    expect(result).toMatchObject({
      executionStatus: 'timed_out',
      decision: 'incomplete',
      evidence: { reason: 'deadline_exceeded' },
    });
    expect(result.evidence.result).toBeUndefined();
    expect(result.evidence.publication).toBeUndefined();
  });

  it('cancels a started worker and does not return passing evidence', async () => {
    const controller = new AbortController();
    const execution = executeMockStage(input, 10000, controller.signal);
    controller.abort();
    const result = await execution;
    expect(result).toMatchObject({
      executionStatus: 'cancelled',
      decision: 'incomplete',
      evidence: { reason: 'cancelled' },
    });
    expect(result.evidence.result).toBeUndefined();
    expect(result.evidence.publication).toBeUndefined();
  });

  it('rejects pre-cancelled work and invalid deadlines without a completed result', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await executeMockStage(input, 10000, controller.signal)).executionStatus).toBe(
      'cancelled',
    );
    for (const timeout of [0, -1, NaN, Infinity, 1.5, 10001]) {
      expect((await executeMockStage(input, timeout)).executionStatus).toBe('failed');
    }
  });
});
