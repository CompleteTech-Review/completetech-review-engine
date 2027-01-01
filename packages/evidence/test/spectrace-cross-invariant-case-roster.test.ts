import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceCrossInvariantCaseRoster } from '../src/spectrace-cross-invariant-case-roster.js';

const scope = {
  tenantId: 'tenant-a',
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};
const provenance = { toolName: 'fixture-runner', toolVersion: '1.0', tier: 1 as const };

function report(xml: string, tier: 0 | 1 | 2 = 1) {
  return normalizeJunit(Buffer.from(xml), { ...provenance, tier }, []);
}

const findingFor = (
  invariantId: string,
  evidenceLevel:
    'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified' = 'model_inferred',
  headSha = scope.headSha,
) => ({
  invariantId,
  headSha,
  evidenceLevel,
});

describe('SpecTrace cross-invariant case roster', () => {
  it('resolves identical classname and display names by explicit artifact ID and index', () => {
    const passingXml =
      '<testsuite name="suite"><testcase classname="Billing.Spec" name="rounds total"/></testsuite>';
    const failingXml =
      '<testsuite name="suite"><testcase classname="Billing.Spec" name="rounds total"><failure/></testcase></testsuite>';

    const result = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings: [findingFor('inv-passing'), findingFor('inv-failing')],
      roster: [
        {
          caseId: 'case-pass',
          invariantId: 'inv-passing',
          artifactId: 'artifact-pass',
          testIndex: 0,
          scope,
        },
        {
          caseId: 'case-fail',
          invariantId: 'inv-failing',
          artifactId: 'artifact-fail',
          testIndex: 0,
          scope,
        },
      ],
      inventory: [
        { artifactId: 'artifact-pass', scope },
        { artifactId: 'artifact-fail', scope },
      ],
      reportCopies: [
        { artifactId: 'artifact-pass', report: report(passingXml) },
        { artifactId: 'artifact-fail', report: report(failingXml) },
      ],
      complete: true,
    });

    expect(result.findings).toEqual([
      findingFor('inv-passing', 'model_inferred'),
      findingFor('inv-failing', 'test_reproduced'),
    ]);
    expect(result.coverage).toEqual([
      {
        invariantId: 'inv-failing',
        expectedCaseIds: ['case-fail'],
        observedCaseIds: ['case-fail'],
        missingCaseIds: [],
        cases: [
          {
            caseId: 'case-fail',
            artifactId: 'artifact-fail',
            testIndex: 0,
            status: 'failed',
          },
        ],
      },
      {
        invariantId: 'inv-passing',
        expectedCaseIds: ['case-pass'],
        observedCaseIds: ['case-pass'],
        missingCaseIds: [],
        cases: [
          {
            caseId: 'case-pass',
            artifactId: 'artifact-pass',
            testIndex: 0,
            status: 'passed',
          },
        ],
      },
    ]);
    expect(result.summary).toBe('CI evidence available.');
    expect(result.card).toBe('CI evidence available.');
  });

  it('rejects two roster claims on the same artifact ID and test index', () => {
    const xml =
      '<testsuite name="suite"><testcase classname="Billing.Spec" name="case"><failure/></testcase></testsuite>';

    expect(() =>
      evaluateSpecTraceCrossInvariantCaseRoster({
        scope,
        findings: [findingFor('inv-a'), findingFor('inv-b')],
        roster: [
          {
            caseId: 'case-a',
            invariantId: 'inv-a',
            artifactId: 'shared-artifact',
            testIndex: 0,
            scope,
          },
          {
            caseId: 'case-b',
            invariantId: 'inv-b',
            artifactId: 'shared-artifact',
            testIndex: 0,
            scope,
          },
        ],
        inventory: [{ artifactId: 'shared-artifact', scope }],
        reportCopies: [{ artifactId: 'shared-artifact', report: report(xml) }],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace artifact link');
  });

  it('rejects duplicate claims on the same index even when the artifact is absent', () => {
    expect(() =>
      evaluateSpecTraceCrossInvariantCaseRoster({
        scope,
        findings: [findingFor('inv-a'), findingFor('inv-b')],
        roster: [
          {
            caseId: 'case-a',
            invariantId: 'inv-a',
            artifactId: 'missing-artifact',
            testIndex: 1,
            scope,
          },
          {
            caseId: 'case-b',
            invariantId: 'inv-b',
            artifactId: 'missing-artifact',
            testIndex: 1,
            scope,
          },
        ],
        inventory: [],
        reportCopies: [],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace artifact link');
  });

  it('reports an absent artifact as missing coverage without letting a complete sibling hide it', () => {
    const xml =
      '<testsuite name="suite"><testcase classname="Auth.Spec" name="allows owner"><failure/></testcase></testsuite>';

    const result = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings: [findingFor('inv-complete'), findingFor('inv-missing')],
      roster: [
        {
          caseId: 'case-complete',
          invariantId: 'inv-complete',
          artifactId: 'artifact-present',
          testIndex: 0,
          scope,
        },
        {
          caseId: 'case-missing',
          invariantId: 'inv-missing',
          artifactId: 'artifact-absent',
          testIndex: 0,
          scope,
        },
      ],
      inventory: [{ artifactId: 'artifact-present', scope }],
      reportCopies: [{ artifactId: 'artifact-present', report: report(xml) }],
      complete: true,
    });

    expect(result.findings).toEqual([
      findingFor('inv-complete', 'test_reproduced'),
      findingFor('inv-missing', 'model_inferred'),
    ]);
    expect(result.coverage).toEqual([
      {
        invariantId: 'inv-complete',
        expectedCaseIds: ['case-complete'],
        observedCaseIds: ['case-complete'],
        missingCaseIds: [],
        cases: [
          {
            caseId: 'case-complete',
            artifactId: 'artifact-present',
            testIndex: 0,
            status: 'failed',
          },
        ],
      },
      {
        invariantId: 'inv-missing',
        expectedCaseIds: ['case-missing'],
        observedCaseIds: [],
        missingCaseIds: ['case-missing'],
        cases: [
          {
            caseId: 'case-missing',
            artifactId: 'artifact-absent',
            testIndex: 0,
            status: 'missing',
          },
        ],
      },
    ]);
  });

  it('observes skipped cases without promoting their finding', () => {
    const xml =
      '<testsuite name="suite"><testcase classname="Billing.Spec" name="skips zero"><skipped/></testcase></testsuite>';

    const result = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings: [findingFor('inv-skipped')],
      roster: [
        {
          caseId: 'case-skip',
          invariantId: 'inv-skipped',
          artifactId: 'artifact-skip',
          testIndex: 0,
          scope,
        },
      ],
      inventory: [{ artifactId: 'artifact-skip', scope }],
      reportCopies: [{ artifactId: 'artifact-skip', report: report(xml) }],
      complete: true,
    });

    expect(result.findings).toEqual([findingFor('inv-skipped', 'model_inferred')]);
    expect(result.coverage[0]).toEqual({
      invariantId: 'inv-skipped',
      expectedCaseIds: ['case-skip'],
      observedCaseIds: ['case-skip'],
      missingCaseIds: [],
      cases: [
        {
          caseId: 'case-skip',
          artifactId: 'artifact-skip',
          testIndex: 0,
          status: 'skipped',
        },
      ],
    });
  });

  it.each([
    ['tenantId', { ...scope, tenantId: 'tenant-b' }],
    ['installationId', { ...scope, installationId: 999 }],
    ['repositoryId', { ...scope, repositoryId: 888 }],
    ['headSha', { ...scope, headSha: 'b'.repeat(40) }],
  ])('rejects stale roster scope before projecting findings (%s)', (_field, badScope) => {
    const xml =
      '<testsuite name="suite"><testcase classname="Billing.Spec" name="ok"><failure/></testcase></testsuite>';

    expect(() =>
      evaluateSpecTraceCrossInvariantCaseRoster({
        scope,
        findings: [findingFor('inv-valid'), findingFor('inv-stale')],
        roster: [
          {
            caseId: 'case-valid',
            invariantId: 'inv-valid',
            artifactId: 'artifact-a',
            testIndex: 0,
            scope,
          },
          {
            caseId: 'case-stale',
            invariantId: 'inv-stale',
            artifactId: 'artifact-b',
            testIndex: 0,
            scope: badScope,
          },
        ],
        inventory: [
          { artifactId: 'artifact-a', scope },
          { artifactId: 'artifact-b', scope },
        ],
        reportCopies: [
          { artifactId: 'artifact-a', report: report(xml) },
          { artifactId: 'artifact-b', report: report(xml) },
        ],
        complete: true,
      }),
    ).toThrow('SpecTrace roster scope mismatch');
  });

  it('produces identical results when inventory and report copy order is reversed', () => {
    const xmlA =
      '<testsuite name="suite"><testcase classname="A.Spec" name="shared"><failure/></testcase></testsuite>';
    const xmlB = '<testsuite name="suite"><testcase classname="A.Spec" name="shared"/></testsuite>';

    const roster = [
      {
        caseId: 'case-b',
        invariantId: 'inv-b',
        artifactId: 'artifact-b',
        testIndex: 0,
        scope,
      },
      {
        caseId: 'case-a',
        invariantId: 'inv-a',
        artifactId: 'artifact-a',
        testIndex: 0,
        scope,
      },
    ];
    const findings = [findingFor('inv-a'), findingFor('inv-b')];

    const forward = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings,
      roster,
      inventory: [
        { artifactId: 'artifact-a', scope },
        { artifactId: 'artifact-b', scope },
      ],
      reportCopies: [
        { artifactId: 'artifact-a', report: report(xmlA) },
        { artifactId: 'artifact-b', report: report(xmlB) },
      ],
      complete: true,
    });

    const reversed = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings,
      roster: [...roster].reverse(),
      inventory: [
        { artifactId: 'artifact-b', scope },
        { artifactId: 'artifact-a', scope },
      ],
      reportCopies: [
        { artifactId: 'artifact-b', report: report(xmlB) },
        { artifactId: 'artifact-a', report: report(xmlA) },
      ],
      complete: true,
    });

    expect(reversed).toEqual(forward);
    expect(forward.findings).toEqual([
      findingFor('inv-a', 'test_reproduced'),
      findingFor('inv-b', 'model_inferred'),
    ]);
  });

  it('promotes only the linked failed case and leaves unlinked or stronger findings unchanged', () => {
    const xml =
      '<testsuite name="suite">' +
      '<testcase classname="Shared" name="case"><failure/></testcase>' +
      '<testcase classname="Shared" name="case"><failure/></testcase>' +
      '</testsuite>';

    const result = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings: [
        findingFor('inv-linked-fail', 'static_tool'),
        findingFor('inv-unlinked', 'model_inferred'),
        findingFor('inv-runtime', 'runtime_verified'),
      ],
      roster: [
        {
          caseId: 'case-1',
          invariantId: 'inv-linked-fail',
          artifactId: 'artifact-a',
          testIndex: 0,
          scope,
        },
        {
          caseId: 'case-2',
          invariantId: 'inv-runtime',
          artifactId: 'artifact-a',
          testIndex: 1,
          scope,
        },
      ],
      inventory: [{ artifactId: 'artifact-a', scope }],
      reportCopies: [{ artifactId: 'artifact-a', report: report(xml) }],
      complete: true,
    });

    expect(result.findings).toEqual([
      findingFor('inv-linked-fail', 'test_reproduced'),
      findingFor('inv-unlinked', 'model_inferred'),
      findingFor('inv-runtime', 'runtime_verified'),
    ]);
  });

  it('preserves empty versus incomplete summary and card text', () => {
    const emptyComplete = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings: [findingFor('inv-a')],
      roster: [],
      inventory: [],
      reportCopies: [],
      complete: true,
    });
    const emptyIncomplete = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings: [findingFor('inv-a')],
      roster: [],
      inventory: [],
      reportCopies: [],
      complete: false,
    });

    expect(emptyComplete.card).toBe('No CI evidence available.');
    expect(emptyComplete.summary).toBe('No CI evidence available.');
    expect(emptyIncomplete.card).toBe('CI evidence snapshot is incomplete.');
    expect(emptyIncomplete.summary).toBe('CI evidence snapshot is incomplete.');
  });

  it('does not promote from a Tier 0 report', () => {
    const xml =
      '<testsuite name="suite"><testcase classname="Billing" name="case"><failure/></testcase></testsuite>';

    const result = evaluateSpecTraceCrossInvariantCaseRoster({
      scope,
      findings: [findingFor('inv-t0')],
      roster: [
        {
          caseId: 'case-t0',
          invariantId: 'inv-t0',
          artifactId: 'artifact-t0',
          testIndex: 0,
          scope,
        },
      ],
      inventory: [{ artifactId: 'artifact-t0', scope }],
      reportCopies: [{ artifactId: 'artifact-t0', report: report(xml, 0) }],
      complete: true,
    });

    expect(result.findings).toEqual([findingFor('inv-t0', 'model_inferred')]);
    expect(result.summary).toBe('No CI evidence available.');
  });

  it('rejects duplicate case IDs in the roster', () => {
    expect(() =>
      evaluateSpecTraceCrossInvariantCaseRoster({
        scope,
        findings: [findingFor('inv-a')],
        roster: [
          {
            caseId: 'dup-case',
            invariantId: 'inv-a',
            artifactId: 'artifact-a',
            testIndex: 0,
            scope,
          },
          {
            caseId: 'dup-case',
            invariantId: 'inv-a',
            artifactId: 'artifact-a',
            testIndex: 1,
            scope,
          },
        ],
        inventory: [],
        reportCopies: [],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace cross-invariant roster');
  });

  it('rejects conflicting report copies for the same artifact via the artifact link evaluator', () => {
    const failingXml =
      '<testsuite name="suite"><testcase classname="Billing" name="case"><failure/></testcase></testsuite>';
    const passingXml =
      '<testsuite name="suite"><testcase classname="Billing" name="case"/></testsuite>';

    expect(() =>
      evaluateSpecTraceCrossInvariantCaseRoster({
        scope,
        findings: [findingFor('inv-a')],
        roster: [
          {
            caseId: 'case-a',
            invariantId: 'inv-a',
            artifactId: 'artifact-a',
            testIndex: 0,
            scope,
          },
        ],
        inventory: [{ artifactId: 'artifact-a', scope }],
        reportCopies: [
          { artifactId: 'artifact-a', report: report(failingXml) },
          { artifactId: 'artifact-a', report: report(passingXml) },
        ],
        complete: true,
      }),
    ).toThrow('Conflicting SpecTrace artifact report copies');
  });
});
