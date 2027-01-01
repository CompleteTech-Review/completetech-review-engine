import { describe, expect, it } from 'vitest';
import { attributeTestPilotCoverage } from '../src/testpilot-coverage-attribution.js';

const scope = { installationId: 9, repositoryId: 41, headSha: 'b'.repeat(40) };
const finding = { id: 'f1', evidenceLevel: 'model_inferred' as const };
const location = { ...scope, findingId: 'f1', path: 'src/a.ts', range: { start: 10, end: 20 } };
const report = {
  ...scope,
  reportId: 'r1',
  tier: 1 as const,
  files: [
    {
      ...scope,
      path: 'src/a.ts',
      covered: [{ start: 10, end: 14 }],
      uncovered: [{ start: 15, end: 17 }],
    },
  ],
};
const base = { scope, findings: [finding], locations: [location], reports: [report] };

describe('TestPilot coverage attribution', () => {
  it('splits overlapping observations at finding ranges and distinguishes zero-hit from unmeasured lines', () => {
    const result = attributeTestPilotCoverage({
      ...base,
      reports: [
        report,
        {
          ...report,
          reportId: 'r2',
          files: [{ ...scope, path: 'src/a.ts', covered: [{ start: 12, end: 16 }], uncovered: [] }],
        },
      ],
    });
    expect(result.coverage).toEqual([
      {
        reportId: 'r1',
        findingId: 'f1',
        path: 'src/a.ts',
        status: 'covered',
        range: { start: 10, end: 14 },
      },
      {
        reportId: 'r1',
        findingId: 'f1',
        path: 'src/a.ts',
        status: 'uncovered',
        range: { start: 15, end: 17 },
      },
      {
        reportId: 'r1',
        findingId: 'f1',
        path: 'src/a.ts',
        status: 'unmeasured',
        range: { start: 18, end: 20 },
      },
      {
        reportId: 'r2',
        findingId: 'f1',
        path: 'src/a.ts',
        status: 'unmeasured',
        range: { start: 10, end: 11 },
      },
      {
        reportId: 'r2',
        findingId: 'f1',
        path: 'src/a.ts',
        status: 'covered',
        range: { start: 12, end: 16 },
      },
      {
        reportId: 'r2',
        findingId: 'f1',
        path: 'src/a.ts',
        status: 'unmeasured',
        range: { start: 17, end: 20 },
      },
    ]);
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('keeps the same line in different files independent and absent coverage is empty', () => {
    const result = attributeTestPilotCoverage({
      scope,
      findings: [finding],
      locations: [location, { ...location, path: 'src/b.ts' }],
      reports: [
        {
          ...scope,
          reportId: 'r',
          tier: 2,
          files: [{ ...scope, path: 'src/a.ts', covered: [{ start: 10, end: 20 }], uncovered: [] }],
        },
      ],
    });
    expect(result.coverage).toHaveLength(1);
    expect(result.coverage[0]?.path).toBe('src/a.ts');
    const absent = attributeTestPilotCoverage({ ...base, reports: [] });
    expect(absent.coverage).toEqual([]);
    expect(absent.summary).toContain('No CI evidence');
  });

  it('rejects stale scopes, duplicate identities and overlapping ambiguous ranges', () => {
    expect(() =>
      attributeTestPilotCoverage({ ...base, reports: [{ ...report, headSha: 'c'.repeat(40) }] }),
    ).toThrow();
    expect(() => attributeTestPilotCoverage({ ...base, reports: [report, report] })).toThrow();
    expect(() =>
      attributeTestPilotCoverage({ ...base, locations: [location, location] }),
    ).toThrow();
    expect(() =>
      attributeTestPilotCoverage({
        ...base,
        reports: [
          {
            ...report,
            files: [
              {
                ...scope,
                path: 'src/a.ts',
                covered: [
                  { start: 10, end: 12 },
                  { start: 12, end: 15 },
                ],
                uncovered: [],
              },
            ],
          },
        ],
      }),
    ).toThrow();
  });

  it('is stable under reordered inputs and allows an independently verified failed test to promote', () => {
    const testEvidence = {
      ...scope,
      id: 'test-1',
      kind: 'test-runs' as const,
      tier: 1 as const,
      source: 'test' as const,
      outcome: 'failed' as const,
      matchedFindingId: 'f1',
    };
    const left = attributeTestPilotCoverage({ ...base, testEvidence: [testEvidence] });
    const right = attributeTestPilotCoverage({
      ...base,
      reports: [...base.reports].reverse(),
      locations: [...base.locations].reverse(),
      testEvidence: [testEvidence],
    });
    expect(right).toEqual(left);
    expect(left.findings[0]?.evidenceLevel).toBe('test_reproduced');
    const contextual = attributeTestPilotCoverage(base);
    expect(contextual.findings[0]?.evidenceLevel).toBe('model_inferred');
  });
});
