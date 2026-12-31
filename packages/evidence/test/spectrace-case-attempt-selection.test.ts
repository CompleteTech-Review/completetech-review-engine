import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceParameterizedInvariantAttempts } from '../src/spectrace-case-attempt-selection.js';

const headSha = 'a'.repeat(40);
const scope = { tenantId: 'tenant-a', installationId: 101, repositoryId: 202, headSha };
const finding = { invariantId: 'invoice-total', headSha, evidenceLevel: 'model_inferred' as const };
const roster = [
  {
    caseId: 'usd',
    classname: 'InvoiceCases.USD',
    name: 'calculates total',
    invariantId: finding.invariantId,
  },
  {
    caseId: 'eur',
    classname: 'InvoiceCases.EUR',
    name: 'calculates total',
    invariantId: finding.invariantId,
  },
];
const provenance = { toolName: 'vitest', toolVersion: '5.1', tier: 1 as const };

function report(classname: string, status: 'passed' | 'failed' | 'skipped') {
  const outcome = status === 'passed' ? '' : `<${status === 'failed' ? 'failure' : status}/>`;
  return normalizeJunit(
    Buffer.from(
      `<testsuite><testcase classname="${classname}" name="calculates total">${outcome}</testcase></testsuite>`,
    ),
    provenance,
    [],
  );
}

function attempt(
  caseId: string,
  attemptId: string,
  status: 'passed' | 'failed' | 'skipped',
  overrides: Record<string, unknown> = {},
) {
  const testCase = roster.find((item) => item.caseId === caseId)!;
  return {
    runId: 'run-1',
    caseId,
    attemptId,
    scope,
    report: report(testCase.classname!, status),
    ...overrides,
  };
}

const expectedFinalAttempts = roster.map(({ caseId }) => ({
  runId: 'run-1',
  caseId,
  attemptId: `${caseId}-final`,
  headSha,
}));

function evaluate(attempts: ReturnType<typeof attempt>[], expected = expectedFinalAttempts) {
  return evaluateSpecTraceParameterizedInvariantAttempts({
    scope,
    invariantId: finding.invariantId,
    finding,
    roster,
    expectedFinalAttempts: expected,
    attempts,
    complete: true,
  });
}

describe('SpecTrace parameterized invariant attempt selection', () => {
  it('selects the expected final passing attempt instead of an earlier failure', () => {
    const result = evaluate([
      attempt('usd', 'usd-final', 'failed', { runId: 'older-run' }),
      attempt('usd', 'usd-first', 'failed'),
      attempt('usd', 'usd-final', 'passed'),
    ]);
    expect(result.cases.find(({ caseId }) => caseId === 'usd')?.status).toBe('passed');
    expect(result.finding.evidenceLevel).toBe('model_inferred');
    expect(result.explanation).toContain('1/2 cases executed; 1 missing');
  });

  it('selects the expected final failed attempt after an earlier pass', () => {
    const result = evaluate([
      attempt('usd', 'usd-first', 'passed'),
      attempt('usd', 'usd-final', 'failed'),
    ]);
    expect(result.cases.find(({ caseId }) => caseId === 'usd')?.status).toBe('failed');
    expect(result.finding.evidenceLevel).toBe('test_reproduced');
  });

  it('does not fall back to an earlier failure when the final attempt is interrupted or skipped', () => {
    const interrupted = evaluate([attempt('usd', 'usd-first', 'failed')]);
    expect(interrupted.cases.find(({ caseId }) => caseId === 'usd')?.status).toBe('missing');
    expect(interrupted.finding.evidenceLevel).toBe('model_inferred');

    const skipped = evaluate([
      attempt('usd', 'usd-first', 'failed'),
      attempt('usd', 'usd-final', 'skipped'),
    ]);
    expect(skipped.cases.find(({ caseId }) => caseId === 'usd')?.status).toBe('skipped');
    expect(skipped.finding.evidenceLevel).toBe('model_inferred');
  });

  it('selects parallel parameter rows by case identity when names match across classes', () => {
    const result = evaluate([
      attempt('eur', 'eur-final', 'failed'),
      attempt('usd', 'usd-final', 'passed'),
    ]);
    expect(result.cases.map(({ caseId, status }) => [caseId, status])).toEqual([
      ['usd', 'passed'],
      ['eur', 'failed'],
    ]);
    expect(result.finding.evidenceLevel).toBe('test_reproduced');
  });

  it('keeps duplicate and contradictory observations inside the selected attempt ambiguous', () => {
    const duplicate = evaluate([
      attempt('usd', 'usd-final', 'failed'),
      attempt('usd', 'usd-final', 'failed'),
    ]);
    expect(duplicate.cases.find(({ caseId }) => caseId === 'usd')?.status).toBe('duplicate');
    expect(duplicate.finding.evidenceLevel).toBe('model_inferred');

    const contradictory = evaluate([
      attempt('usd', 'usd-final', 'failed'),
      attempt('usd', 'usd-final', 'passed'),
    ]);
    expect(contradictory.cases.find(({ caseId }) => caseId === 'usd')?.status).toBe(
      'contradictory',
    );
    expect(contradictory.finding.evidenceLevel).toBe('model_inferred');
  });

  it('rejects stale report and expected-final heads', () => {
    expect(() =>
      evaluate([
        attempt('usd', 'usd-final', 'failed', { scope: { ...scope, headSha: 'b'.repeat(40) } }),
      ]),
    ).toThrow();
    expect(() =>
      evaluate(
        [attempt('usd', 'usd-final', 'failed')],
        [{ ...expectedFinalAttempts[0]!, headSha: 'b'.repeat(40) }, expectedFinalAttempts[1]!],
      ),
    ).toThrow();
  });

  it('is independent of report arrival order', () => {
    const arrivals = [
      attempt('usd', 'usd-old', 'failed'),
      attempt('eur', 'eur-final', 'failed'),
      attempt('usd', 'usd-final', 'passed'),
    ];
    expect(evaluate([...arrivals].reverse())).toEqual(evaluate(arrivals));
  });

  it('rejects unbounded attempt inventories', () => {
    const attempts = Array.from({ length: 1_001 }, () => attempt('usd', 'usd-old', 'failed'));
    expect(() => evaluate(attempts)).toThrow();
  });
});
