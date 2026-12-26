import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceCi } from '../src/spectrace-ci.js';

const scope = { tenantId: 'tenant', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const report = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="invariant fails"><failure/></testcase><testcase name="passes"/></testsuite>',
  ),
  { toolName: 'runner', toolVersion: '1', tier: 1 },
  [],
);
const findings = [
  {
    invariantId: 'invoice-total',
    headSha: scope.headSha,
    evidenceLevel: 'model_inferred' as const,
  },
  { invariantId: 'other', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
];
const evidence = { scope, report, links: [{ testIndex: 0, invariantId: 'invoice-total' }] };

describe('SpecTrace CI evidence', () => {
  it('raises only the explicitly linked invariant for a failed test', () => {
    const result = evaluateSpecTraceCi({ scope, findings, reports: [evidence], complete: true });
    const promoted = result.findings.filter((f) => f.evidenceLevel === 'test_reproduced');
    expect(promoted).toHaveLength(1);
    expect(result.findings.map((f) => f.evidenceLevel)).toEqual(['test_reproduced', 'static_tool']);
    expect(result.card).toContain('CI evidence available');
    expect(result.summary).toContain('CI evidence available');
    expect(findings[0]!.evidenceLevel).toBe('model_inferred');
  });

  it('does not raise for passing, unlinked, tier zero, or errored tests', () => {
    const errorReport = normalizeJunit(
      Buffer.from('<testsuite><testcase name="error"><error/></testcase></testsuite>'),
      { toolName: 'runner', toolVersion: '1', tier: 2 },
      [],
    );
    for (const candidate of [
      { ...evidence, links: [{ testIndex: 1, invariantId: 'invoice-total' }] },
      { ...evidence, links: [] },
      { ...evidence, report: { ...report, tier: 0 as const } },
      { ...evidence, report: errorReport },
    ]) {
      expect(
        evaluateSpecTraceCi({ scope, findings, reports: [candidate], complete: true }).findings,
      ).toEqual(findings);
    }
  });

  it('distinguishes confirmed absence from an incomplete source snapshot', () => {
    const absent = evaluateSpecTraceCi({ scope, findings, reports: [], complete: true });
    expect(absent.card).toContain('No CI evidence');
    expect(absent.summary).toContain('No CI evidence');
    const incomplete = evaluateSpecTraceCi({ scope, findings, reports: [], complete: false });
    expect(incomplete.card).toContain('incomplete');
    expect(incomplete.summary).toContain('incomplete');
  });

  it.each(['tenantId', 'installationId', 'repositoryId', 'headSha'] as const)(
    'rejects a mismatched %s',
    (key) => {
      expect(() =>
        evaluateSpecTraceCi({
          scope,
          findings,
          reports: [
            {
              ...evidence,
              scope: { ...scope, [key]: key === 'headSha' ? 'b'.repeat(40) : 'wrong' },
            },
          ],
          complete: true,
        }),
      ).toThrow();
    },
  );

  it('rejects findings from another head even when the invariant matches', () => {
    expect(() =>
      evaluateSpecTraceCi({
        scope,
        findings: [{ ...findings[0]!, headSha: 'b'.repeat(40) }],
        reports: [evidence],
        complete: true,
      }),
    ).toThrow('SpecTrace finding head mismatch');
  });

  it('rejects duplicate links split across entries for the same report', () => {
    const other = { ...evidence, links: [{ testIndex: 0, invariantId: 'other' }] };
    expect(() =>
      evaluateSpecTraceCi({ scope, findings, reports: [evidence, other], complete: true }),
    ).toThrow('Invalid SpecTrace CI link');
    const distinct = { ...other, report: { ...report } };
    const result = evaluateSpecTraceCi({
      scope,
      findings,
      reports: [evidence, distinct],
      complete: true,
    });
    expect(result.findings.map((finding) => finding.evidenceLevel)).toEqual([
      'test_reproduced',
      'test_reproduced',
    ]);
  });

  it('rejects invalid or ambiguous links and malformed scope', () => {
    for (const links of [
      [{ testIndex: 7, invariantId: 'invoice-total' }],
      [{ testIndex: 0, invariantId: '' }],
      [
        { testIndex: 0, invariantId: 'invoice-total' },
        { testIndex: 0, invariantId: 'other' },
      ],
    ]) {
      expect(() =>
        evaluateSpecTraceCi({ scope, findings, reports: [{ ...evidence, links }], complete: true }),
      ).toThrow();
    }
    expect(() =>
      evaluateSpecTraceCi({
        scope: { ...scope, headSha: 'short' },
        findings,
        reports: [],
        complete: true,
      }),
    ).toThrow();
  });
});
