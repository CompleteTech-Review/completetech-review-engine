import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceParameterizedInvariant } from '../src/spectrace-parameterized-invariants.js';

const scope = {
  tenantId: 'tenant-a',
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};
const finding = {
  invariantId: 'invoice-total',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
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
  {
    caseId: 'tax',
    classname: 'TaxCases',
    name: 'calculates total',
    invariantId: finding.invariantId,
  },
];
const provenance = { toolName: 'vitest', toolVersion: '5.1', tier: 1 as const };

function report(xml: string) {
  return normalizeJunit(Buffer.from(xml), provenance, []);
}

function run(xml: string, complete = true) {
  return evaluateSpecTraceParameterizedInvariant({
    scope,
    invariantId: finding.invariantId,
    finding,
    roster,
    reports: [{ scope, report: report(xml) }],
    complete,
  });
}

describe('SpecTrace parameterized invariants', () => {
  it('matches exact classname and name, and reports source and review scope', () => {
    const result = run(
      '<testsuite><testcase classname="InvoiceCases.USD" name="calculates total"><failure/></testcase>' +
        '<testcase classname="InvoiceCases.EUR" name="calculates total"/>' +
        '<testcase classname="TaxCases" name="calculates total"/></testsuite>',
    );

    expect(result.cases.map(({ caseId, status }) => [caseId, status])).toEqual([
      ['usd', 'failed'],
      ['eur', 'passed'],
      ['tax', 'passed'],
    ]);
    expect(result.finding.evidenceLevel).toBe('test_reproduced');
    expect(result.source).toEqual(['vitest']);
    expect(result.scope).toEqual(scope);
    expect(result.explanation.length).toBeLessThanOrEqual(500);
  });

  it('promotes only a uniquely observed failed roster case', () => {
    const result = run(
      '<testsuite><testcase classname="InvoiceCases.USD" name="calculates total"><failure/></testcase>' +
        '<testcase classname="TaxCases" name="calculates total"/></testsuite>',
    );
    expect(result.cases.map(({ status }) => status)).toEqual(['failed', 'missing', 'passed']);
    expect(result.finding.evidenceLevel).toBe('test_reproduced');
  });

  it('keeps missing, skipped, errors, duplicates, and contradictions distinct', () => {
    const result = run(
      '<testsuite><testcase classname="InvoiceCases.USD" name="calculates total"><skipped/></testcase>' +
        '<testcase classname="InvoiceCases.USD" name="calculates total"><error/></testcase>' +
        '<testcase classname="TaxCases" name="calculates total"><error/></testcase></testsuite>',
    );
    expect(result.cases.map(({ status }) => status)).toEqual(['contradictory', 'missing', 'error']);
    expect(
      run(
        '<testsuite><testcase classname="InvoiceCases.USD" name="calculates total"><skipped/></testcase>' +
          '<testcase classname="TaxCases" name="calculates total"><error/></testcase></testsuite>',
      ).cases.map(({ status }) => status),
    ).toEqual(['skipped', 'missing', 'error']);
  });

  it('does not promote duplicate observations or an unrelated parameter failure', () => {
    const duplicate = run(
      '<testsuite><testcase classname="InvoiceCases.USD" name="calculates total"><failure/></testcase>' +
        '<testcase classname="InvoiceCases.USD" name="calculates total"><failure/></testcase>' +
        '<testcase classname="TaxCases" name="calculates total"/></testsuite>',
    );
    expect(duplicate.cases[0]?.status).toBe('duplicate');
    expect(duplicate.finding.evidenceLevel).toBe('model_inferred');
    const unrelated = run(
      '<testsuite><testcase classname="OtherCases" name="calculates total"><failure/></testcase>' +
        '<testcase classname="TaxCases" name="calculates total"/></testsuite>',
    );
    expect(unrelated.finding.evidenceLevel).toBe('model_inferred');
  });

  it('reports no CI and incomplete snapshots without implying unobserved cases passed', () => {
    const absent = evaluateSpecTraceParameterizedInvariant({
      scope,
      invariantId: finding.invariantId,
      finding,
      roster,
      reports: [],
      complete: true,
    });
    const incomplete = run(
      '<testsuite><testcase classname="TaxCases" name="calculates total"/></testsuite>',
      false,
    );
    expect(absent.source).toEqual([]);
    expect(absent.explanation).toContain('No CI evidence');
    expect(absent.cases.map(({ status }) => status)).toEqual(['missing', 'missing', 'missing']);
    expect(incomplete.explanation).toContain('incomplete');
  });

  it('rejects a stale head and a roster bound to another invariant', () => {
    expect(() =>
      evaluateSpecTraceParameterizedInvariant({
        scope,
        invariantId: finding.invariantId,
        finding,
        roster: [{ ...roster[0]!, invariantId: 'other' }],
        reports: [],
        complete: true,
      }),
    ).toThrow();
    expect(() =>
      evaluateSpecTraceParameterizedInvariant({
        scope,
        invariantId: finding.invariantId,
        finding: { ...finding, invariantId: 'another-invariant' },
        roster,
        reports: [],
        complete: true,
      }),
    ).toThrow();
    expect(() =>
      evaluateSpecTraceParameterizedInvariant({
        scope,
        invariantId: finding.invariantId,
        finding,
        roster,
        reports: [
          {
            scope: { ...scope, headSha: 'b'.repeat(40) },
            report: report(
              '<testsuite><testcase classname="InvoiceCases.USD" name="calculates total"/></testsuite>',
            ),
          },
        ],
        complete: true,
      }),
    ).toThrow();
  });
  it('matches normalized JUnit identities up to 1024 characters', () => {
    const classname = 'c'.repeat(1024);
    const name = 'n'.repeat(1024);
    const input = {
      scope,
      invariantId: finding.invariantId,
      finding,
      roster: [{ caseId: 'long', classname, name, invariantId: finding.invariantId }],
      reports: [
        {
          scope,
          report: report(
            `<testsuite><testcase classname="${classname}" name="${name}"><failure/></testcase></testsuite>`,
          ),
        },
      ],
      complete: true,
    };
    expect(evaluateSpecTraceParameterizedInvariant(input).cases[0]?.status).toBe('failed');
    expect(evaluateSpecTraceParameterizedInvariant(input).finding.evidenceLevel).toBe(
      'test_reproduced',
    );
    expect(() =>
      evaluateSpecTraceParameterizedInvariant({
        ...input,
        roster: [{ ...input.roster[0]!, name: 'n'.repeat(1025) }],
      }),
    ).toThrow();
    expect(() =>
      evaluateSpecTraceParameterizedInvariant({
        ...input,
        roster: [{ ...input.roster[0]!, classname: 'c'.repeat(1025) }],
      }),
    ).toThrow();
  });
});
