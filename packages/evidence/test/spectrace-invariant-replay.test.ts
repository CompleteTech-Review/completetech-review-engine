import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceCiWithArtifacts } from '../src/spectrace-artifact-links.js';

const scope = {
  tenantId: 'tenant-replay',
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};
const provenance = { toolName: 'synthetic-runner', toolVersion: '1.0', tier: 1 as const };
const findings = [
  {
    invariantId: 'invoice-total',
    headSha: scope.headSha,
    evidenceLevel: 'model_inferred' as const,
  },
  { invariantId: 'tax-rounding', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
  {
    invariantId: 'refund-window',
    headSha: scope.headSha,
    evidenceLevel: 'runtime_verified' as const,
  },
];

function report(outcome: 'failed' | 'passed' | 'skipped' = 'failed') {
  const result = outcome === 'failed' ? '<failure/>' : outcome === 'skipped' ? '<skipped/>' : '';
  return normalizeJunit(
    Buffer.from(`<testsuite><testcase name="same displayed test">${result}</testcase></testsuite>`),
    provenance,
    [],
  );
}

const inventory = ['billing-a', 'billing-b', 'checkout'].map((artifactId) => ({
  artifactId,
  scope,
}));
const trustedLinks = [
  { artifactId: 'billing-a', testIndex: 0, invariantId: 'invoice-total' },
  { artifactId: 'billing-b', testIndex: 0, invariantId: 'tax-rounding' },
  { artifactId: 'checkout', testIndex: 0, invariantId: 'refund-window' },
];

describe('SpecTrace invariant replay across JUnit artifacts', () => {
  it('keeps same-name, same-index cases bound to their explicitly linked artifacts', () => {
    const artifacts = [
      { artifactId: 'billing-a', report: report('failed') },
      { artifactId: 'billing-b', report: report('passed') },
      { artifactId: 'checkout', report: report('failed') },
    ];
    expect(
      artifacts.map(({ report: junit }) => [junit.testCases[0]?.name, junit.testCases[0]?.status]),
    ).toEqual([
      ['same displayed test', 'failed'],
      ['same displayed test', 'passed'],
      ['same displayed test', 'failed'],
    ]);

    const evaluate = (reportCopies = artifacts) =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings,
        inventory,
        reportCopies,
        links: trustedLinks,
        complete: true,
      });

    const original = evaluate();
    expect(original.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'test_reproduced',
      'static_tool',
      'runtime_verified',
    ]);

    const changed = evaluate([
      { artifactId: 'billing-a', report: report('passed') },
      ...artifacts.slice(1),
    ]);
    expect(changed.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'model_inferred',
      'static_tool',
      'runtime_verified',
    ]);
    expect(changed.findings[1]).toEqual(original.findings[1]);
    expect(changed.findings[2]).toEqual(original.findings[2]);
    expect(original.card).toBe('CI evidence available.');
    expect(original.summary).toBe('CI evidence available.');
  });

  it('collapses equivalent copies and rejects conflicting copies', () => {
    const canonical = report('failed');
    const result = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings,
      inventory: [{ artifactId: 'billing-a', scope }],
      reportCopies: [
        { artifactId: 'billing-a', report: canonical },
        { artifactId: 'billing-a', report: report('failed') },
      ],
      links: [{ artifactId: 'billing-a', testIndex: 0, invariantId: 'invoice-total' }],
      complete: true,
    });
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');

    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings,
        inventory: [{ artifactId: 'billing-a', scope }],
        reportCopies: [
          { artifactId: 'billing-a', report: canonical },
          { artifactId: 'billing-a', report: report('passed') },
        ],
        links: [{ artifactId: 'billing-a', testIndex: 0, invariantId: 'invoice-total' }],
        complete: true,
      }),
    ).toThrow('Conflicting SpecTrace artifact report copies');
  });

  it('rejects report copies absent from inventory and stale inventory scope', () => {
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings,
        inventory: [],
        reportCopies: [{ artifactId: 'missing-member', report: report('failed') }],
        links: [],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace artifact report');

    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings,
        inventory: [{ artifactId: 'stale', scope: { ...scope, headSha: 'b'.repeat(40) } }],
        reportCopies: [{ artifactId: 'stale', report: report('failed') }],
        links: [{ artifactId: 'stale', testIndex: 0, invariantId: 'invoice-total' }],
        complete: true,
      }),
    ).toThrow('SpecTrace CI scope mismatch');
  });

  it('reports complete availability without promotion when relevant cases do not fail', () => {
    const result = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings,
      inventory: [{ artifactId: 'billing-a', scope }],
      reportCopies: [{ artifactId: 'billing-a', report: report('skipped') }],
      links: [{ artifactId: 'billing-a', testIndex: 0, invariantId: 'invoice-total' }],
      complete: true,
    });
    expect(result.findings).toEqual(findings);
    expect(result.card).toBe('CI evidence available.');
    expect(result.summary).toBe('CI evidence available.');
  });

  it('reports card and summary absence and incompleteness separately', () => {
    const completeEmpty = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings,
      inventory: [],
      reportCopies: [],
      links: [],
      complete: true,
    });
    expect(completeEmpty.card).toBe('No CI evidence available.');
    expect(completeEmpty.summary).toBe('No CI evidence available.');

    const incomplete = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings,
      inventory: [],
      reportCopies: [],
      links: [],
      complete: false,
    });
    expect(incomplete.card).toBe('CI evidence snapshot is incomplete.');
    expect(incomplete.summary).toBe('CI evidence snapshot is incomplete.');
  });
});
