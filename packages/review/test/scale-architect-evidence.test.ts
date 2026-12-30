import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessScaleArchitectEvidence } from '../src/scale-architect-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const item = {
  ...scope,
  findingId: finding.id,
  tool: 'k6-stress',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'report-1',
};
const assess = (evidence: unknown[], complete = true) =>
  assessScaleArchitectEvidence({ scope, finding, evidence, complete });

describe('ScaleArchitect CI evidence', () => {
  it('accepts declared tools and only elevates matching reproduced results', () => {
    const manifest = JSON.parse(
      readFileSync(
        new URL('../../../schemas/specialists/agent-scale-architect.v1.json', import.meta.url),
        'utf8',
      ),
    ) as { evidenceByTier: Record<string, string[]> };
    for (const tool of ['k6-stress', 'toxiproxy', 'broker-diagnostics']) {
      expect(manifest.evidenceByTier['1']).toContain(tool);
      expect(assess([{ ...item, tool }])).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1'],
      });
      expect(
        assess([{ ...item, tool, tier: 2, source: 'runtime', evidenceLevel: 'runtime_verified' }])
          .evidenceLevel,
      ).toBe('runtime_verified');
    }
    for (const change of [
      { findingId: 'another' },
      { outcome: 'passed' },
      { outcome: 'inconclusive' },
    ]) {
      expect(assess([{ ...item, ...change }])).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
  });
  it('uses the strongest matching level and deduplicates references', () => {
    const runtime = {
      ...item,
      source: 'runtime',
      evidenceLevel: 'runtime_verified',
      evidenceRef: 'report-2',
    };
    expect(assess([runtime, item, item])).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['report-1', 'report-2'],
    });
  });
  it('rejects mismatched scope and invalid or untrusted levels', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { tool: 'other' },
      { source: 'test', evidenceLevel: 'runtime_verified' },
      { source: 'static_tool', evidenceLevel: 'test_reproduced' },
      { evidenceRef: '' },
    ]) {
      expect(() => assess([{ ...item, ...change }])).toThrow();
    }
    expect(() =>
      assessScaleArchitectEvidence({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        evidence: [],
        complete: true,
      }),
    ).toThrow();
    for (const evidenceLevel of ['static_tool', 'test_reproduced', 'runtime_verified']) {
      expect(() =>
        assessScaleArchitectEvidence({
          scope,
          finding: { ...finding, evidenceLevel },
          evidence: [],
          complete: true,
        }),
      ).toThrow();
    }
  });
  it('distinguishes no evidence, incomplete snapshots, and unrelated evidence in both outputs', () => {
    for (const [items, complete, text] of [
      [[], true, 'No CI evidence'],
      [[], false, 'unknown'],
      [[{ ...item, findingId: 'other' }], true, 'none reproduces'],
      [[item], true, 'Matching CI evidence'],
    ] as const) {
      const result = assess([...items], complete);
      expect(result.card).toContain(text);
      expect(result.summary).toContain(text);
      if (items.length === 0 || items[0]?.findingId !== finding.id) {
        expect(result).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
      }
      if (!complete) expect(result.card).toContain('incomplete');
    }
  });
});

describe('opaque finding identity validation', () => {
  const evaluate = (id: string, findingId: string) =>
    assessScaleArchitectEvidence({
      scope,
      finding: { ...finding, id },
      evidence: [{ ...item, findingId }],
      complete: true,
    });

  it('rejects matching and one-sided blank identifiers', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() => evaluate(blank, blank)).toThrow();
      expect(() => evaluate(blank, 'valid')).toThrow();
      expect(() => evaluate('valid', blank)).toThrow();
    }
  });

  it('compares valid padded identities exactly and accepts a current-head match', () => {
    for (const [id, findingId] of [
      ['id', ' id'],
      ['id ', 'id'],
      [' id', 'id '],
    ] as const) {
      expect(evaluate(id, findingId)).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
    expect(evaluate(' id ', ' id ')).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['report-1'],
    });
  });
});

describe('opaque evidence reference identity', () => {
  it('rejects empty and whitespace-only evidence references', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() => assess([{ ...item, evidenceRef: blank }])).toThrow();
    }
  });

  it('preserves distinct padded and unpadded references in deterministic order across declared tools', () => {
    for (const tool of ['k6-stress', 'toxiproxy', 'broker-diagnostics']) {
      const unpadded = { ...item, tool, evidenceRef: 'report-1' };
      const padded = { ...item, tool, evidenceRef: 'report-1 ' };
      expect(assess([unpadded, padded])).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1', 'report-1 '],
      });
      expect(assess([padded, unpadded])).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1', 'report-1 '],
      });
    }
  });

  it('collapses exact duplicate references and excludes unrelated or inconclusive results', () => {
    const padded = { ...item, evidenceRef: ' report-1 ' };
    expect(assess([padded, padded])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [' report-1 '],
    });
    expect(
      assess([
        { ...item, findingId: 'other', evidenceRef: ' other-ref ' },
        { ...item, outcome: 'passed', evidenceRef: ' passed-ref ' },
        { ...item, outcome: 'inconclusive', evidenceRef: ' inconclusive-ref ' },
      ]),
    ).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
  });

  it('enforces the 200-character limit on the supplied string without trimming', () => {
    const exactLimit = ` ${'r'.repeat(198)} `;
    expect(exactLimit).toHaveLength(200);
    expect(assess([{ ...item, evidenceRef: exactLimit }])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [exactLimit],
    });
    for (const overLimit of [` ${'r'.repeat(200)}`, `${'r'.repeat(200)} `]) {
      expect(overLimit).toHaveLength(201);
      expect(overLimit.trim()).toHaveLength(200);
      expect(() => assess([{ ...item, evidenceRef: overLimit }])).toThrow();
    }
  });
});
