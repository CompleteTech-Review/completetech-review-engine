import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessLocaleGuardEvidence } from '../src/locale-guard-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const expectedTarget = { locale: 'en-XA', direction: 'ltr' };
const item = {
  ...scope,
  findingId: finding.id,
  tool: 'playwright-pseudolocalization',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'report-1',
  locale: expectedTarget.locale,
  direction: expectedTarget.direction,
};
const assess = (evidence: unknown[], complete = true, target = expectedTarget) =>
  assessLocaleGuardEvidence({ scope, expectedTarget: target, finding, evidence, complete });

describe('LocaleGuard CI evidence', () => {
  it('rejects blank finding and report IDs without normalizing opaque IDs', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      for (const [findingId, reportId] of [
        [blank, blank],
        [blank, 'valid'],
        ['valid', blank],
      ]) {
        expect(() =>
          assessLocaleGuardEvidence({
            scope,
            expectedTarget,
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
        assessLocaleGuardEvidence({
          scope,
          expectedTarget,
          finding: { ...finding, id: findingId },
          complete: true,
          evidence: [{ ...item, findingId: reportId }],
        }),
      ).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    }
    expect(
      assessLocaleGuardEvidence({
        scope,
        expectedTarget,
        finding: { ...finding, id: ' id ' },
        complete: true,
        evidence: [{ ...item, findingId: ' id ' }],
      }),
    ).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['report-1'] });
  });
  it('accepts declared tools and only elevates matching reproduced results', () => {
    const manifest = JSON.parse(
      readFileSync(
        new URL('../../../schemas/specialists/agent-locale-guard.v1.json', import.meta.url),
        'utf8',
      ),
    ) as { evidenceByTier: Record<string, string[]> };
    for (const tool of ['playwright-pseudolocalization', 'playwright-rtl-tests']) {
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
      assessLocaleGuardEvidence({
        scope,
        expectedTarget,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        evidence: [],
        complete: true,
      }),
    ).toThrow();
    for (const evidenceLevel of ['static_tool', 'test_reproduced', 'runtime_verified']) {
      expect(
        assessLocaleGuardEvidence({
          scope,
          expectedTarget,
          finding: { ...finding, evidenceLevel },
          evidence: [],
          complete: true,
        }).evidenceLevel,
      ).toBe(evidenceLevel);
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
  it('binds pseudo-localization and RTL observations to the trusted locale and direction', () => {
    const wrongLocale = {
      ...item,
      locale: 'fr-FR',
      evidenceRef: 'wrong-locale',
    };
    const wrongDirection = {
      ...item,
      tool: 'playwright-rtl-tests',
      direction: 'rtl',
      evidenceRef: 'wrong-direction',
    };
    const rightPseudo = {
      ...item,
      evidenceRef: 'right-pseudo',
    };
    const rightRtl = {
      ...item,
      tool: 'playwright-rtl-tests',
      locale: 'ar-SA',
      direction: 'rtl',
      evidenceRef: 'right-rtl',
    };
    expect(assess([wrongLocale, wrongDirection])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: expect.stringContaining('none reproduces'),
    });
    expect(assess([wrongLocale, wrongDirection, rightPseudo])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['right-pseudo'],
    });
    expect(
      assess([wrongLocale, rightPseudo, rightRtl], true, { locale: 'ar-SA', direction: 'rtl' }),
    ).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['right-rtl'],
    });
  });
  it('retains stale scope rejection and incomplete collection messaging with unrelated targets', () => {
    expect(() => assess([{ ...item, headSha: 'b'.repeat(40) }], false)).toThrow(
      'LocaleGuard evidence scope mismatch',
    );
    const result = assess([{ ...item, locale: 'fr-FR' }], false);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toContain('none reproduces');
    expect(result.card).toContain('incomplete');
  });
});
