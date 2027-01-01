import { describe, expect, it } from 'vitest';
import { assessLocalePlaywrightCaseLinks } from '../src/locale-playwright-case-links.js';

const scope = { installationId: 12, repositoryId: 34, headSha: 'a'.repeat(40) };
const finding = {
  id: 'locale-finding',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const expectedTarget = { locale: 'en-XA', direction: 'ltr' as const };
const association = {
  ...scope,
  project: 'web-ltr',
  suite: 'checkout',
  caseId: 'renders translated labels',
  findingId: finding.id,
  locale: expectedTarget.locale,
  direction: expectedTarget.direction,
  authorized: true,
};
const testCase = {
  ...scope,
  project: association.project,
  suite: association.suite,
  caseId: association.caseId,
  status: 'failed' as const,
  classification: 'locale-guard-reproduction' as const,
  tool: 'playwright-pseudolocalization' as const,
  tier: 1 as const,
  evidenceRef: 'run-1/case-1',
};
const assess = (cases: unknown[], associations: unknown[] = [association], complete = true) =>
  assessLocalePlaywrightCaseLinks({
    scope,
    finding,
    expectedTarget,
    complete,
    associations,
    cases,
  });

describe('LocaleGuard Playwright case links', () => {
  it('joins by project, suite and case ID and requires an authorized target association', () => {
    const rtlProject = {
      ...association,
      project: 'web-rtl',
      direction: 'rtl' as const,
      locale: 'ar-SA',
    };
    const rtlCase = { ...testCase, project: 'web-rtl', evidenceRef: 'rtl-run' };
    expect(assess([testCase, rtlCase], [association, rtlProject])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['run-1/case-1'],
    });
    expect(assess([testCase], [{ ...association, authorized: false }])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: expect.stringContaining('No CI evidence'),
    });
    expect(assess([testCase], [{ ...association, project: 'other-project' }]).evidenceRefs).toEqual(
      [],
    );
    expect(assess([testCase], [{ ...association, direction: 'rtl' }]).evidenceRefs).toEqual([]);
  });

  it('rejects wrong scope or head before assessing evidence', () => {
    expect(() => assess([{ ...testCase, headSha: 'b'.repeat(40) }])).toThrow('scope mismatch');
    expect(() => assess([testCase], [{ ...association, repositoryId: 99 }])).toThrow(
      'scope mismatch',
    );
    expect(() => assess([testCase], [association], true)).not.toThrow();
    expect(() =>
      assessLocalePlaywrightCaseLinks({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        expectedTarget,
        complete: true,
        associations: [],
        cases: [],
      }),
    ).toThrow('scope mismatch');
  });

  it('does not promote generic failures, skipped cases, unclassified results or an unresolved retry', () => {
    const genericFailure = { ...testCase, classification: 'unclassified' as const };
    const skipped = { ...testCase, status: 'skipped' as const, evidenceRef: 'skip' };
    const retry = { ...testCase, status: 'inconclusive' as const, evidenceRef: 'retry' };
    expect(assess([genericFailure, skipped])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    expect(assess([testCase, retry])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      repeatedCases: [{ count: 2, ambiguous: true }],
    });
  });

  it('retains incomplete wording and promotes a matched pseudo-localization reproduction', () => {
    const partial = assess([testCase], [association], false);
    expect(partial).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['run-1/case-1'],
    });
    expect(partial.card).toContain('incomplete');
    const wrongTarget = assess([testCase], [{ ...association, locale: 'fr-FR' }]);
    expect(wrongTarget).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
  });
});
