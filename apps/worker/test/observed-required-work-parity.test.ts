import { describe, expect, it } from 'vitest';
import type { ReviewInput } from '@ctr/review';
import { executeMockStageSequence } from '../src/mock-stage.js';

const base: ReviewInput = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  repository: 'synthetic/required-work-parity',
  pullRequestNumber: 23,
  headSha: 'b'.repeat(40),
  files: [
    { path: 'src/clean.ts', content: 'export const answer = 42;\n' },
    { path: 'src/clean.test.ts', content: 'export const expectedAnswer = 42;\n' },
  ],
};

const failureModes = ['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const;
const unsuccessfulRequiredStatuses = ['failed', 'missing', 'skipped'] as const;

async function run(input: ReviewInput, observed: boolean) {
  return executeMockStageSequence(input, 30_000, new AbortController().signal, observed);
}

function expectNoIndependentFinding(result: Awaited<ReturnType<typeof run>>) {
  expect(result.evidence.result?.findings).toEqual([]);
  expect(result.evidence.publication?.summary.findings).toMatchObject({ total: 0 });
}

function expectNoWrites(result: Awaited<ReturnType<typeof run>>) {
  expect(result.evidence.publication).toMatchObject({ dryRun: true, writes: [] });
}

describe('required work parity in the real two-stage mock sequence', () => {
  it('preserves successful clean work in both fixed and observed paths', async () => {
    for (const observed of [false, true]) {
      const result = await run(
        { ...base, mandatoryTools: [{ tool: 'tests', required: true, status: 'passed' }] },
        observed,
      );

      expect(result).toMatchObject({ executionStatus: 'completed', decision: 'non_blocking' });
      expect(result.evidence.result?.decision.mandatoryTools).toMatchObject([
        { tool: 'tests', required: true, status: 'passed' },
      ]);
      expect(result.evidence.publication?.summary).toMatchObject({
        completion: 'complete',
        checkConclusion: 'success',
        effectiveFailureMode: 'fail_closed',
      });
      expectNoIndependentFinding(result);
      expectNoWrites(result);
      if (observed) expect(result.evidence.observations).toEqual([]);
      else expect(result.evidence).not.toHaveProperty('observations');
    }
  }, 90_000);

  it.each(unsuccessfulRequiredStatuses)(
    'keeps required tool status %s non-passing for every supported failure mode in both paths',
    async (status) => {
      for (const failureMode of failureModes) {
        const input: ReviewInput = {
          ...base,
          mandatoryTools: [{ tool: 'tests', required: true, status }],
          failureMode,
        };
        const fixed = await run(input, false);
        const observed = await run(input, true);

        for (const result of [fixed, observed]) {
          expect(result.executionStatus).toBe('completed');
          expect(result.decision).not.toBe('non_blocking');
          expect(result.evidence.result?.decision.mandatoryTools).toMatchObject([
            { tool: 'tests', required: true, status },
          ]);
          expect(result.evidence.publication?.summary).toMatchObject({
            effectiveFailureMode: 'fail_closed',
            failureMode,
          });
          expect(['failed', 'incomplete']).toContain(
            result.evidence.publication?.summary.completion,
          );
          expect(['failure', 'action_required']).toContain(
            result.evidence.publication?.summary.checkConclusion,
          );
          expectNoIndependentFinding(result);
          expectNoWrites(result);
        }

        expect(observed.executionStatus).toBe(fixed.executionStatus);
        expect(observed.decision).toBe(fixed.decision);
        expect(observed.evidence.publication?.summary).toMatchObject({
          decisionOutcome: fixed.evidence.publication?.summary.decisionOutcome,
          completion: fixed.evidence.publication?.summary.completion,
          checkConclusion: fixed.evidence.publication?.summary.checkConclusion,
          effectiveFailureMode: fixed.evidence.publication?.summary.effectiveFailureMode,
          failureMode: fixed.evidence.publication?.summary.failureMode,
        });
      }
    },
    180_000,
  );

  it('keeps a substantive blocker when all required tools succeed', async () => {
    const input: ReviewInput = {
      ...base,
      files: [
        { path: 'src/clean.ts', content: 'export const answer = 42;\n' },
        { path: 'src/clean.test.ts', content: 'export const expectedAnswer = 42;\n' },
        { path: 'src/unsafe.ts', content: 'export const run = (input: string) => eval(input);\n' },
      ],
      mandatoryTools: [{ tool: 'tests', required: true, status: 'passed' }],
      failureMode: 'fail_open',
    };

    for (const observed of [false, true]) {
      const result = await run(input, observed);
      expect(result).toMatchObject({ executionStatus: 'completed', decision: 'blocking' });
      expect(result.evidence.result?.decision.mandatoryTools).toMatchObject([
        { tool: 'tests', required: true, status: 'passed' },
      ]);
      expect(
        result.evidence.result?.findings.some((finding) => finding.severity === 'blocker'),
      ).toBe(true);
      expect(result.evidence.publication?.summary).toMatchObject({
        checkConclusion: 'failure',
        effectiveFailureMode: 'fail_open',
      });
      expectNoWrites(result);
    }
  }, 90_000);
});
