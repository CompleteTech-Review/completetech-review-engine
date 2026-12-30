import { describe, expect, it } from 'vitest';
import { assessLocaleTargetMatrix } from '../src/locale-target-matrix.js';

const scope = { installationId: 4, repositoryId: 9, headSha: 'c'.repeat(40) };
const level = 'model_inferred' as const;
const makeTarget = (locale: string, direction: 'ltr' | 'rtl', tool: string, id: string) => ({
  locale,
  direction,
  tool,
  finding: { id, evidenceLevel: level },
});
const makeEvidence = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  findingId: 'pseudo-en',
  tool: 'playwright-pseudolocalization',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'report-a',
  locale: 'en-XA',
  direction: 'ltr',
  ...overrides,
});

describe('assessLocaleTargetMatrix', () => {
  it('keeps locale directions and tool findings isolated and deduplicates references', () => {
    const result = assessLocaleTargetMatrix({
      scope,
      complete: true,
      expectedTargets: [
        makeTarget('en-XA', 'ltr', 'playwright-pseudolocalization', 'pseudo-en'),
        makeTarget('ar-SA', 'rtl', 'playwright-rtl-tests', 'rtl-ar'),
        makeTarget('ar-SA', 'rtl', 'playwright-pseudolocalization', 'pseudo-ar'),
        makeTarget('en-XA', 'rtl', 'playwright-rtl-tests', 'rtl-en'),
      ],
      evidence: [
        makeEvidence(),
        makeEvidence(),
        makeEvidence({
          findingId: 'rtl-ar',
          tool: 'playwright-rtl-tests',
          locale: 'ar-SA',
          direction: 'rtl',
          outcome: 'passed',
          evidenceLevel: 'test_reproduced',
          evidenceRef: 'rtl-pass',
        }),
        makeEvidence({
          findingId: 'pseudo-ar',
          locale: 'ar-SA',
          direction: 'rtl',
          evidenceRef: 'pseudo-ar-fail',
        }),
      ],
    });

    expect(
      result.targets.map(({ locale, direction, tool, coverage, evidenceLevel, evidenceRefs }) => ({
        locale,
        direction,
        tool,
        coverage,
        evidenceLevel,
        evidenceRefs,
      })),
    ).toEqual([
      {
        locale: 'ar-SA',
        direction: 'rtl',
        tool: 'playwright-pseudolocalization',
        coverage: 'verified',
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['pseudo-ar-fail'],
      },
      {
        locale: 'ar-SA',
        direction: 'rtl',
        tool: 'playwright-rtl-tests',
        coverage: 'verified',
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      },
      {
        locale: 'en-XA',
        direction: 'ltr',
        tool: 'playwright-pseudolocalization',
        coverage: 'verified',
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-a'],
      },
      {
        locale: 'en-XA',
        direction: 'rtl',
        tool: 'playwright-rtl-tests',
        coverage: 'missing',
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      },
    ]);
    expect(result).toMatchObject({ verifiedCount: 3, missingCount: 1, unknownCount: 0 });
  });

  it('marks absence unknown for incomplete inventories and keeps empty evidence text on card and summary', () => {
    const expectedTargets = [
      makeTarget('en-XA', 'ltr', 'playwright-pseudolocalization', 'pseudo-en'),
    ];
    const unknown = assessLocaleTargetMatrix({
      scope,
      expectedTargets,
      evidence: [],
      complete: false,
    });
    expect(unknown.targets[0]?.coverage).toBe('unknown');
    expect(unknown.card).toContain('unknown');
    expect(unknown.summary).toBe(unknown.card);

    const empty = assessLocaleTargetMatrix({
      scope,
      expectedTargets,
      evidence: [],
      complete: true,
    });
    expect(empty.targets[0]?.coverage).toBe('missing');
    expect(empty.card).toContain('No CI evidence');
    expect(empty.summary).toBe(empty.card);
  });

  it('rejects stale heads, wrong repositories, duplicate targets, and malformed scope', () => {
    const base = {
      scope,
      complete: true,
      expectedTargets: [makeTarget('en-XA', 'ltr', 'playwright-pseudolocalization', 'pseudo-en')],
      evidence: [makeEvidence()],
    };
    for (const override of [{ headSha: 'd'.repeat(40) }, { repositoryId: 10 }]) {
      expect(() =>
        assessLocaleTargetMatrix({ ...base, evidence: [makeEvidence(override)] }),
      ).toThrow('Locale target matrix scope mismatch');
    }
    expect(() =>
      assessLocaleTargetMatrix({
        ...base,
        expectedTargets: [...base.expectedTargets, ...base.expectedTargets],
      }),
    ).toThrow('expected targets must be distinct');
    expect(() =>
      assessLocaleTargetMatrix({
        ...base,
        scope: { ...scope, headSha: 'bad' },
      }),
    ).toThrow();
  });
});
