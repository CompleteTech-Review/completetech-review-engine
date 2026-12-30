import { describe, expect, it } from 'vitest';
import { assessModelGuardCi } from '../src/model-guard-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'model_inferred' as const };
const observation = {
  ...scope,
  findingId: finding.id,
  tool: 'promptfoo' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'reproduced' as const,
  evidenceRef: 'report-1',
};
const input = () => ({ scope, finding, complete: true, evidence: [observation] });

describe('ModelGuard CI assessment', () => {
  it('rejects blank links and keeps opaque IDs exact', () => {
    const assess = (id: string, findingId: string) =>
      assessModelGuardCi({
        ...input(),
        finding: { ...finding, id },
        evidence: [{ ...observation, findingId }],
      });
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() => assess(blank, blank)).toThrow();
      expect(() => assess(blank, 'valid')).toThrow();
      expect(() => assess('valid', blank)).toThrow();
    }
    expect(assess('valid', 'valid').evidenceLevel).toBe('test_reproduced');
    expect(assess(' valid', 'valid').evidenceLevel).toBe('model_inferred');
    expect(assess('valid', 'valid ').evidenceLevel).toBe('model_inferred');
    expect(assess(' valid ', ' valid ').evidenceLevel).toBe('test_reproduced');
    expect(assess('x'.repeat(512), 'x'.repeat(512)).evidenceLevel).toBe('test_reproduced');
    expect(() => assess('x'.repeat(513), 'valid')).toThrow();
    expect(() => assess('valid', 'x'.repeat(513))).toThrow();
  });
  it('promotes only independently matched reproductions, retaining references', () => {
    for (const tool of ['promptfoo', 'deepeval', 'garak'] as const) {
      for (const tier of [1, 2] as const) {
        expect(
          assessModelGuardCi({ ...input(), evidence: [{ ...observation, tool, tier }] }),
        ).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['report-1'] });
      }
    }
    for (const change of [
      { findingId: 'other' },
      { outcome: 'passed' },
      { outcome: 'inconclusive' },
    ]) {
      expect(
        assessModelGuardCi({ ...input(), evidence: [{ ...observation, ...change }] }).evidenceLevel,
      ).toBe('model_inferred');
    }
  });
  it('uses verified runtime evidence and does not downgrade prior evidence', () => {
    expect(
      assessModelGuardCi({ ...input(), evidence: [{ ...observation, source: 'runtime' }] })
        .evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessModelGuardCi({ ...input(), finding: { ...finding, evidenceLevel: 'runtime_verified' } })
        .evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('rejects mismatched scope and invalid evidence before returning a result', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { source: 'static' },
      { tool: 'unknown' },
      { evidenceRef: ' ' },
    ]) {
      expect(() =>
        assessModelGuardCi({ ...input(), evidence: [{ ...observation, ...change }] }),
      ).toThrow();
    }
    expect(() =>
      assessModelGuardCi({ ...input(), finding: { ...finding, headSha: 'b'.repeat(40) } }),
    ).toThrow();
  });
  it('distinguishes absent, unmatched and incomplete evidence in both outputs', () => {
    for (const [complete, evidence, expected] of [
      [true, [], 'No CI evidence is available'],
      [false, [], 'CI evidence availability is unknown'],
      [true, [{ ...observation, findingId: 'other' }], 'none reproduces this finding'],
      [false, [observation], 'snapshot is incomplete'],
    ] as const) {
      const result = assessModelGuardCi({ ...input(), complete, evidence });
      expect(result.card).toContain(expected);
      expect(result.summary).toContain(expected);
    }
  });
  it('rejects blank evidence references and keeps opaque references exact across declared tools', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() =>
        assessModelGuardCi({ ...input(), evidence: [{ ...observation, evidenceRef: blank }] }),
      ).toThrow();
    }
    for (const tool of ['promptfoo', 'deepeval', 'garak'] as const) {
      const unpadded = { ...observation, tool, evidenceRef: 'report-1' };
      const padded = { ...observation, tool, evidenceRef: 'report-1 ' };
      expect(assessModelGuardCi({ ...input(), evidence: [unpadded, padded] })).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1', 'report-1 '],
      });
      expect(assessModelGuardCi({ ...input(), evidence: [padded, unpadded] })).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1', 'report-1 '],
      });
    }
    const exactDuplicate = { ...observation, evidenceRef: ' report-1 ' };
    expect(
      assessModelGuardCi({ ...input(), evidence: [exactDuplicate, exactDuplicate] }),
    ).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [' report-1 '],
    });
    expect(
      assessModelGuardCi({
        ...input(),
        evidence: [
          { ...observation, findingId: 'other', evidenceRef: ' other-ref ' },
          { ...observation, outcome: 'passed', evidenceRef: ' passed-ref ' },
          { ...observation, outcome: 'inconclusive', evidenceRef: ' inconclusive-ref ' },
        ],
      }),
    ).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    const exactLimit = ` ${'r'.repeat(198)} `;
    expect(exactLimit).toHaveLength(200);
    expect(
      assessModelGuardCi({ ...input(), evidence: [{ ...observation, evidenceRef: exactLimit }] }),
    ).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [exactLimit],
    });
    for (const overLimit of [` ${'r'.repeat(200)}`, `${'r'.repeat(200)} `]) {
      expect(overLimit).toHaveLength(201);
      expect(overLimit.trim()).toHaveLength(200);
      expect(() =>
        assessModelGuardCi({ ...input(), evidence: [{ ...observation, evidenceRef: overLimit }] }),
      ).toThrow();
    }
  });
});
