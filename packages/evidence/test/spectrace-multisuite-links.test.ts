import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceCi } from '../src/spectrace-ci.js';

const scope = {
  tenantId: 'tenant-a',
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};
const provenance = { toolName: 'fixture-runner', toolVersion: '1.0', tier: 1 as const };

// This fixture represents a separately trusted source of report-local test mappings.
const trustedLinks = [{ testIndex: 1, invariantId: 'invoice-total' }] as const;

const multiSuiteReport = normalizeJunit(
  Buffer.from(
    '<testsuites>' +
      '<testsuite name="billing"><testcase name="same display name" /></testsuite>' +
      '<testsuite name="checkout">' +
      '<testcase name="same display name"><failure message="invoice-total" /></testcase>' +
      '<testcase name="invoice-total"><skipped message="invoice-total" /></testcase>' +
      '<testcase name="setup"><error message="invoice-total" /></testcase>' +
      '</testsuite></testsuites>',
  ),
  provenance,
  [],
);

const otherReport = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="other report pass" />' +
      '<testcase name="same numeric index, different outcome"><skipped/></testcase></testsuite>',
  ),
  provenance,
  [],
);

const skippedOnlyReport = normalizeJunit(
  Buffer.from(
    '<testsuite name="skipped-only">' +
      '<testcase name="pending setup"><skipped/></testcase>' +
      '<testcase name="pending assertion"><skipped/></testcase>' +
      '</testsuite>',
  ),
  provenance,
  [],
);

const findings = [
  {
    invariantId: 'invoice-total',
    headSha: scope.headSha,
    evidenceLevel: 'model_inferred' as const,
  },
  {
    invariantId: 'runtime-check',
    headSha: scope.headSha,
    evidenceLevel: 'runtime_verified' as const,
  },
  { invariantId: 'unchanged', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
];

describe('SpecTrace multi-suite JUnit links', () => {
  it('promotes only the trusted failed-case link across report-local indexes', () => {
    expect(multiSuiteReport.testCases.map(({ name, status }) => [name, status])).toEqual([
      ['same display name', 'passed'],
      ['same display name', 'failed'],
      ['invoice-total', 'skipped'],
      ['setup', 'error'],
    ]);

    const result = evaluateSpecTraceCi({
      scope,
      findings,
      reports: [
        { scope, report: multiSuiteReport, links: [...trustedLinks] },
        { scope, report: otherReport, links: [{ testIndex: 1, invariantId: 'unchanged' }] },
      ],
      complete: true,
    });

    expect(result.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'test_reproduced',
      'runtime_verified',
      'static_tool',
    ]);
    expect(result.card).toBe('CI evidence available.');
    expect(result.summary).toBe('CI evidence available.');
  });

  it('does not infer invariant links from repeated names, XML messages, skipped tests, or errors', () => {
    const noTrustedLink = evaluateSpecTraceCi({
      scope,
      findings,
      reports: [{ scope, report: multiSuiteReport, links: [] }],
      complete: true,
    });
    expect(noTrustedLink.findings).toEqual(findings);

    const skippedLink = evaluateSpecTraceCi({
      scope,
      findings,
      reports: [
        {
          scope,
          report: multiSuiteReport,
          links: [{ testIndex: 2, invariantId: 'invoice-total' }],
        },
      ],
      complete: true,
    });
    expect(skippedLink.findings).toEqual(findings);

    const errorLink = evaluateSpecTraceCi({
      scope,
      findings,
      reports: [
        {
          scope,
          report: multiSuiteReport,
          links: [{ testIndex: 3, invariantId: 'invoice-total' }],
        },
      ],
      complete: true,
    });
    expect(errorLink.findings).toEqual(findings);
  });

  it.each(['tenantId', 'repositoryId', 'installationId'] as const)(
    'rejects a changed %s while retaining the same head',
    (key) => {
      expect(() =>
        evaluateSpecTraceCi({
          scope,
          findings,
          reports: [
            {
              scope: { ...scope, [key]: key === 'installationId' ? 999 : 'different' },
              report: multiSuiteReport,
              links: [...trustedLinks],
            },
          ],
          complete: true,
        }),
      ).toThrow('SpecTrace CI scope mismatch');
    },
  );

  it('distinguishes absent CI from a complete report containing only skipped tests', () => {
    const absent = evaluateSpecTraceCi({ scope, findings, reports: [], complete: true });
    expect(absent.card).toBe('No CI evidence available.');
    expect(absent.summary).toBe('No CI evidence available.');

    expect(skippedOnlyReport.testCases.map(({ status }) => status)).toEqual(['skipped', 'skipped']);

    const skippedOnly = evaluateSpecTraceCi({
      scope,
      findings,
      reports: [{ scope, report: skippedOnlyReport, links: [] }],
      complete: true,
    });
    expect(skippedOnly.card).toBe('CI evidence available.');
    expect(skippedOnly.summary).toBe('CI evidence available.');
    expect(skippedOnly.findings).toEqual(findings);
  });
});
