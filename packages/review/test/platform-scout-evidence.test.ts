import { describe, expect, it } from 'vitest';
import { assessPlatformScoutEvidence, assessScaleArchitectEvidence } from '../src/index.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const item = {
  ...scope,
  findingId: finding.id,
  tool: 'playwright-browser-projects',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'ref-1',
};
const input = { scope, finding, complete: true, evidence: [item] };

describe('PlatformScout CI evidence', () => {
  it('rejects blank finding and report IDs without normalizing opaque IDs', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      for (const [findingId, reportId] of [
        [blank, blank],
        [blank, 'valid'],
        ['valid', blank],
      ]) {
        expect(() =>
          assessPlatformScoutEvidence({
            scope,
            finding: { ...finding, id: findingId },
            complete: true,
            evidence: [{ ...item, findingId: reportId }],
          }),
        ).toThrow();
      }
    }
    for (const [findingId, reportId] of [
      [' id', 'id'],
      ['id', 'id '],
      [' id', 'id '],
    ]) {
      expect(
        assessPlatformScoutEvidence({
          scope,
          finding: { ...finding, id: findingId },
          complete: true,
          evidence: [{ ...item, findingId: reportId }],
        }),
      ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    }
    expect(
      assessPlatformScoutEvidence({
        scope,
        finding: { ...finding, id: ' id ' },
        complete: true,
        evidence: [{ ...item, findingId: ' id ' }],
      }),
    ).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['ref-1'] });
  });
  it.each([
    'playwright-browser-projects',
    'actions-matrix-builds',
    'emulators',
    'browserstack',
    'sauce-labs',
  ])('accepts matching normalized evidence for %s', (tool) => {
    expect(assessPlatformScoutEvidence({ ...input, evidence: [{ ...item, tool }] })).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['ref-1'],
    });
  });
  it('promotes only matching reproduced results and never downgrades', () => {
    const runtime = { ...item, tier: 2, source: 'runtime', evidenceLevel: 'runtime_verified' };
    expect(assessPlatformScoutEvidence({ ...input, evidence: [runtime] }).evidenceLevel).toBe(
      'runtime_verified',
    );
    expect(
      assessPlatformScoutEvidence({
        ...input,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
      }).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessPlatformScoutEvidence({
        ...input,
        evidence: [
          { ...item, findingId: 'other' },
          { ...item, outcome: 'passed' },
          { ...item, outcome: 'inconclusive' },
        ],
      }),
    ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
  });
  it('matches finding IDs exactly, including surrounding whitespace', () => {
    const evidence = [{ ...item, findingId: 'F ', evidenceRef: 'spaced' }];
    expect(
      assessPlatformScoutEvidence({ ...input, finding: { ...finding, id: 'F' }, evidence }),
    ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    expect(
      assessPlatformScoutEvidence({ ...input, finding: { ...finding, id: 'F ' }, evidence }),
    ).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['spaced'] });
    expect(
      assessPlatformScoutEvidence({
        ...input,
        finding: { ...finding, id: 'F ' },
        evidence: [{ ...item, findingId: 'F', evidenceRef: 'unspaced' }],
      }),
    ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
  });
  it('distinguishes absent, unmatched, and incomplete evidence in card and summary', () => {
    const empty = assessPlatformScoutEvidence({ ...input, evidence: [] });
    expect(empty.card).toBe('No CI evidence is available for this review.');
    expect(empty.summary).toBe(empty.card);
    expect(assessPlatformScoutEvidence({ ...input, complete: false, evidence: [] }).card).toContain(
      'unknown',
    );
    expect(
      assessPlatformScoutEvidence({ ...input, evidence: [{ ...item, findingId: 'other' }] }).card,
    ).toContain('none reproduces');
    expect(assessPlatformScoutEvidence({ ...input, complete: false }).card).toContain('incomplete');
  });
  it('limits unmatched incomplete snapshot claims to observed results', () => {
    const result = assessPlatformScoutEvidence({
      ...input,
      complete: false,
      evidence: [{ ...item, outcome: 'passed' }],
    });
    for (const text of [result.card, result.summary]) {
      expect(text).toContain('No result in this incomplete snapshot reproduces the finding');
      expect(text).toContain('Other evidence may exist');
    }
    expect(result.evidenceRefs).toEqual([]);
    expect(result.evidenceLevel).toBe('static_tool');
  });
  it('preserves distinct nonblank evidence references exactly', () => {
    const result = assessPlatformScoutEvidence({
      ...input,
      evidence: [
        { ...item, evidenceRef: 'ref ' },
        { ...item, evidenceRef: 'ref' },
      ],
    });
    expect(result.evidenceRefs).toEqual(['ref', 'ref ']);
    expect(() =>
      assessPlatformScoutEvidence({ ...input, evidence: [{ ...item, evidenceRef: '   ' }] }),
    ).toThrow();
  });
  it('retains the ScaleArchitect assessment export alongside PlatformScout', () => {
    expect(typeof assessScaleArchitectEvidence).toBe('function');
  });
  it('rejects scope mismatch, invalid evidence and inconsistent source levels', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { tool: 'unknown' },
      { source: 'runtime' },
      { evidenceRef: '' },
    ]) {
      expect(() =>
        assessPlatformScoutEvidence({ ...input, evidence: [{ ...item, ...change }] }),
      ).toThrow();
    }
    expect(() =>
      assessPlatformScoutEvidence({ ...input, finding: { ...finding, headSha: 'b'.repeat(40) } }),
    ).toThrow();
    expect(() =>
      assessPlatformScoutEvidence({ ...input, scope: { ...scope, repositoryId: 3 } }),
    ).toThrow();
  });
});
