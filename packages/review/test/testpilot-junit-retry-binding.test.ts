import { describe, expect, it } from 'vitest';
import { bindTestPilotJunitRetries } from '../src/testpilot-junit-retry-binding.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'model_inferred' as const };
const caseResult = (index: number, name: string, overrides: Record<string, unknown> = {}) => ({
  index,
  className: 'ExampleSuite',
  name,
  outcome: 'failed' as const,
  failureText: 'PRIVATE ASSERTION MESSAGE',
  ...overrides,
});
const report = (id: string, cases: ReturnType<typeof caseResult>[]) => ({ ...scope, id, cases });
const binding = (options: Record<string, unknown> = {}) => ({
  runId: 'run-1',
  suiteId: 'suite-1',
  testId: 'test-1',
  attemptId: 'attempt-1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'attempt-1',
  reportId: 'report-1',
  caseIndex: 0,
  expectedClassName: 'ExampleSuite',
  expectedName: 'does thing',
  kind: 'test-runs' as const,
  tier: 1 as const,
  source: 'test' as const,
  matchedFindingId: finding.id,
  ...options,
});
const input = (options: Record<string, unknown> = {}) => ({
  scope,
  findings: [finding],
  complete: true,
  reports: [report('report-1', [caseResult(0, 'does thing')])],
  bindings: [binding()],
  ...options,
});

describe('TestPilot normalized JUnit retry binding', () => {
  it('projects the uniquely bound final failure without exposing failure text', () => {
    const result = bindTestPilotJunitRetries(input());
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(JSON.stringify(result)).not.toContain('PRIVATE ASSERTION MESSAGE');
  });

  it('keeps duplicate names in separate suites independent and maps by report index', () => {
    const result = bindTestPilotJunitRetries(
      input({
        reports: [
          report('second', [caseResult(0, 'same')]),
          report('first', [caseResult(0, 'same')]),
        ],
        bindings: [
          binding({ suiteId: 'suite-a', reportId: 'first', expectedName: 'same' }),
          binding({
            suiteId: 'suite-b',
            reportId: 'second',
            expectedName: 'same',
            attemptId: 'b',
            finalAttemptId: 'b',
            matchedFindingId: null,
          }),
        ],
      }),
    );
    expect(result.terminalEvidence).toHaveLength(2);
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('rejects out of range indices and metadata mismatches', () => {
    expect(() =>
      bindTestPilotJunitRetries(input({ bindings: [binding({ caseIndex: 3 })] })),
    ).toThrow();
    expect(() =>
      bindTestPilotJunitRetries(input({ bindings: [binding({ expectedName: 'other' })] })),
    ).toThrow();
    expect(() =>
      bindTestPilotJunitRetries(input({ bindings: [binding({ expectedClassName: 'other' })] })),
    ).toThrow();
  });

  it('is stable when reports and cases are reordered', () => {
    const reports = [
      report('report-1', [
        caseResult(0, 'does thing'),
        caseResult(1, 'other', { outcome: 'passed' }),
      ]),
    ];
    const bindings = [
      binding(),
      binding({
        suiteId: 'suite-2',
        testId: 'test-2',
        attemptId: 'a2',
        finalAttemptId: 'a2',
        reportId: 'report-1',
        caseIndex: 1,
        expectedName: 'other',
        matchedFindingId: null,
      }),
    ];
    const first = bindTestPilotJunitRetries(input({ reports, bindings }));
    const second = bindTestPilotJunitRetries(
      input({
        reports: [report('report-1', [...reports[0]!.cases].reverse())],
        bindings: [...bindings].reverse(),
      }),
    );
    expect(first.findings).toEqual(second.findings);
    expect(first.terminalEvidence).toEqual(second.terminalEvidence);
  });

  it('does not promote an earlier failure over final success or a skipped final attempt', () => {
    const chain = [
      binding({
        attemptId: 'a1',
        attemptNumber: 1,
        attemptCount: 2,
        finalAttemptId: 'a2',
        reportId: 'r1',
        caseIndex: 0,
        expectedName: 'first',
      }),
      binding({
        attemptId: 'a2',
        attemptNumber: 2,
        attemptCount: 2,
        finalAttemptId: 'a2',
        reportId: 'r2',
        caseIndex: 0,
        expectedName: 'last',
      }),
    ];
    const reports = [
      report('r1', [caseResult(0, 'first')]),
      report('r2', [caseResult(0, 'last', { outcome: 'passed' })]),
    ];
    expect(
      bindTestPilotJunitRetries(input({ bindings: chain, reports })).findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
    expect(
      bindTestPilotJunitRetries(
        input({
          bindings: chain,
          reports: [reports[0]!, report('r2', [caseResult(0, 'last', { outcome: 'skipped' })])],
        }),
      ).findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
  });

  it('withholds incomplete, ambiguous, stale scope, and errored histories', () => {
    expect(() => bindTestPilotJunitRetries(input({ complete: false }))).toThrow();
    expect(() =>
      bindTestPilotJunitRetries(input({ bindings: [binding(), binding({ attemptId: 'other' })] })),
    ).toThrow();
    expect(() =>
      bindTestPilotJunitRetries(
        input({
          reports: [{ ...report('report-1', [caseResult(0, 'does thing')]), repositoryId: 9 }],
        }),
      ),
    ).toThrow('TestPilot JUnit report scope mismatch');
    expect(() =>
      bindTestPilotJunitRetries(
        input({
          reports: [report('report-1', [caseResult(0, 'does thing', { outcome: 'errored' })])],
        }),
      ),
    ).toThrow('JUnit case errored; retry projection withheld');
  });

  it('preserves stronger findings and rejects duplicate or orphan case links', () => {
    expect(
      bindTestPilotJunitRetries(
        input({ findings: [{ id: finding.id, evidenceLevel: 'runtime_verified' }] }),
      ).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
    expect(() =>
      bindTestPilotJunitRetries(input({ bindings: [binding(), binding({ runId: 'run-2' })] })),
    ).toThrow();
    expect(() =>
      bindTestPilotJunitRetries(input({ bindings: [binding({ reportId: 'missing' })] })),
    ).toThrow();
  });

  it('uses the established no evidence wording for a complete empty inventory', () => {
    const result = bindTestPilotJunitRetries(input({ reports: [], bindings: [] }));
    expect(result.summary).toBe('No CI evidence is available for this head.');
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
  });
});
