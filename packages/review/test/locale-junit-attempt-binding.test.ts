import { describe, expect, it } from 'vitest';
import { assessLocaleJunitEvidence } from '../src/locale-junit-attempt-binding.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-locale-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};

const normalizedCase = (overrides: Record<string, unknown> = {}) => ({
  name: 'identical layout test title',
  classname: 'LocaleSuite.spec.ts',
  status: 'failed' as const,
  path: 'src/components/Banner.tsx',
  line: 12,
  message: 'text overflow detected',
  change: 'changed_line' as const,
  ...overrides,
});

const report = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  reportId: 'report-ltr',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  testCases: [normalizedCase()],
  ...overrides,
});

const caseLink = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  reportId: 'report-ltr',
  caseIndex: 0,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  attemptId: 'attempt-ltr-1',
  reproductionConfirmed: true,
  ...overrides,
});

const association = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  findingId: finding.id,
  source: 'test' as const,
  evidenceRef: 'pseudo-evidence-1',
  ...overrides,
});

const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  attemptId: 'attempt-ltr-1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'attempt-ltr-1',
  ...overrides,
});

const input = (overrides: Record<string, unknown> = {}) => ({
  scope,
  finding,
  complete: true,
  reports: [report()],
  caseLinks: [caseLink()],
  associations: [association()],
  attempts: [attempt()],
  ...overrides,
});

describe('LocaleGuard JUnit attempt binding', () => {
  it('handles reordered reports with identical case titles across directions', () => {
    const ltrReport = report({
      reportId: 'report-ltr',
      tool: 'playwright-pseudolocalization',
      locale: 'en-XA',
      direction: 'ltr',
      testCases: [
        normalizedCase({
          name: 'layout does not clip',
          classname: 'Shared.spec.ts',
          status: 'failed',
          message: 'ignored message referencing ar-SA rtl',
        }),
      ],
    });
    const rtlReport = report({
      reportId: 'report-rtl',
      tool: 'playwright-rtl-tests',
      locale: 'ar-SA',
      direction: 'rtl',
      testCases: [
        normalizedCase({
          name: 'layout does not clip',
          classname: 'Shared.spec.ts',
          status: 'failed',
          message: 'ignored message referencing en-XA ltr',
        }),
      ],
    });
    const links = [
      caseLink({ reportId: 'report-ltr', attemptId: 'ltr-1' }),
      caseLink({
        reportId: 'report-rtl',
        tool: 'playwright-rtl-tests',
        locale: 'ar-SA',
        direction: 'rtl',
        attemptId: 'rtl-1',
      }),
    ];
    const associations = [
      association({ evidenceRef: 'ltr-ref' }),
      association({
        tool: 'playwright-rtl-tests',
        locale: 'ar-SA',
        direction: 'rtl',
        evidenceRef: 'rtl-ref',
      }),
    ];
    const attempts = [
      attempt({ attemptId: 'ltr-1', finalAttemptId: 'ltr-1' }),
      attempt({
        tool: 'playwright-rtl-tests',
        locale: 'ar-SA',
        direction: 'rtl',
        attemptId: 'rtl-1',
        finalAttemptId: 'rtl-1',
      }),
    ];

    const forward = assessLocaleJunitEvidence(
      input({ reports: [ltrReport, rtlReport], caseLinks: links, associations, attempts }),
    );
    const reversed = assessLocaleJunitEvidence(
      input({ reports: [rtlReport, ltrReport], caseLinks: links, associations, attempts }),
    );

    expect(forward).toEqual(reversed);
    expect(forward.evidenceLevel).toBe('test_reproduced');
    expect(forward.evidenceRefs).toEqual(['ltr-ref', 'rtl-ref']);
    expect(forward.card).toBe('Matching CI evidence supports this finding.');
    expect(forward.summary).toBe(forward.card);
  });

  it('does not promote a failed attempt followed by a passing rerun', () => {
    const reports = [
      report({
        reportId: 'report-1',
        testCases: [normalizedCase({ status: 'failed' })],
      }),
      report({
        reportId: 'report-2',
        testCases: [normalizedCase({ status: 'passed', message: null })],
      }),
    ];
    const caseLinks = [
      caseLink({ reportId: 'report-1', attemptId: 'a1', reproductionConfirmed: true }),
      caseLink({ reportId: 'report-2', attemptId: 'a2', reproductionConfirmed: false }),
    ];
    const attempts = [
      attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
      attempt({ attemptId: 'a2', attemptNumber: 2, attemptCount: 2, finalAttemptId: 'a2' }),
    ];

    const result = assessLocaleJunitEvidence(input({ reports, caseLinks, attempts }));
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toBe('CI evidence is available, but none reproduces this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('does not promote unconfirmed failures, skipped cases or errored cases', () => {
    for (const scenario of [
      { status: 'failed', reproductionConfirmed: false },
      { status: 'failed', reproductionConfirmed: undefined },
      { status: 'skipped', reproductionConfirmed: true },
      { status: 'error', reproductionConfirmed: true },
    ]) {
      const link = caseLink();
      if (scenario.reproductionConfirmed === undefined) {
        delete (link as { reproductionConfirmed?: boolean }).reproductionConfirmed;
      } else {
        link.reproductionConfirmed = scenario.reproductionConfirmed;
      }
      const result = assessLocaleJunitEvidence(
        input({
          reports: [report({ testCases: [normalizedCase({ status: scenario.status })] })],
          caseLinks: [link],
        }),
      );
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toBe('CI evidence is available, but none reproduces this finding.');
    }
  });

  it('never confers runtime verification from JUnit alone', () => {
    expect(() =>
      assessLocaleJunitEvidence(input({ associations: [association({ source: 'runtime' })] })),
    ).toThrow();

    const alreadyRuntime = assessLocaleJunitEvidence(
      input({ finding: { ...finding, evidenceLevel: 'runtime_verified' } }),
    );
    expect(alreadyRuntime.evidenceLevel).toBe('runtime_verified');
  });

  it('rejects conflicting links, duplicate reports and out-of-bounds indices', () => {
    expect(() =>
      assessLocaleJunitEvidence(
        input({
          reports: [
            report({ testCases: [normalizedCase(), normalizedCase({ status: 'passed' })] }),
          ],
          caseLinks: [
            caseLink({ caseIndex: 0 }),
            caseLink({ caseIndex: 0, reproductionConfirmed: false }),
          ],
        }),
      ),
    ).toThrow(/Conflicting/);

    expect(() =>
      assessLocaleJunitEvidence(
        input({
          reports: [
            report({ testCases: [normalizedCase(), normalizedCase({ status: 'passed' })] }),
          ],
          caseLinks: [caseLink({ caseIndex: 0 }), caseLink({ caseIndex: 1 })],
        }),
      ),
    ).toThrow(/Conflicting/);

    expect(() => assessLocaleJunitEvidence(input({ reports: [report(), report()] }))).toThrow(
      /Duplicate/,
    );

    expect(() =>
      assessLocaleJunitEvidence(input({ caseLinks: [caseLink({ caseIndex: 1 })] })),
    ).toThrow(/out of bounds/);

    expect(() =>
      assessLocaleJunitEvidence(input({ caseLinks: [caseLink({ reportId: 'missing' })] })),
    ).toThrow(/Unknown locale JUnit report/);

    expect(() =>
      assessLocaleJunitEvidence(input({ caseLinks: [caseLink({ attemptId: 'missing' })] })),
    ).toThrow(/Unknown locale JUnit attempt/);
  });

  it('rejects stale heads and installation, repository, tool or target mismatches', () => {
    const staleSha = 'b'.repeat(40);
    expect(() =>
      assessLocaleJunitEvidence(input({ reports: [report({ headSha: staleSha })] })),
    ).toThrow(/scope mismatch/);
    expect(() =>
      assessLocaleJunitEvidence(input({ caseLinks: [caseLink({ headSha: staleSha })] })),
    ).toThrow(/scope mismatch/);
    expect(() =>
      assessLocaleJunitEvidence(input({ associations: [association({ installationId: 99 })] })),
    ).toThrow(/scope mismatch/);
    expect(() =>
      assessLocaleJunitEvidence(input({ attempts: [attempt({ repositoryId: 99 })] })),
    ).toThrow(/scope mismatch/);
    expect(() =>
      assessLocaleJunitEvidence(input({ finding: { ...finding, headSha: staleSha } })),
    ).toThrow(/scope mismatch/);

    expect(() =>
      assessLocaleJunitEvidence(input({ caseLinks: [caseLink({ tool: 'playwright-rtl-tests' })] })),
    ).toThrow(/target mismatch/);
    expect(() =>
      assessLocaleJunitEvidence(input({ caseLinks: [caseLink({ locale: 'fr-FR' })] })),
    ).toThrow(/target mismatch/);
    expect(() =>
      assessLocaleJunitEvidence(input({ caseLinks: [caseLink({ direction: 'rtl' })] })),
    ).toThrow(/target mismatch/);
  });

  it('distinguishes complete versus incomplete empty collections', () => {
    const completeEmpty = assessLocaleJunitEvidence(
      input({ complete: true, reports: [], caseLinks: [], associations: [], attempts: [] }),
    );
    expect(completeEmpty.evidenceLevel).toBe('model_inferred');
    expect(completeEmpty.evidenceRefs).toEqual([]);
    expect(completeEmpty.card).toBe('No CI evidence is available for this review.');
    expect(completeEmpty.summary).toBe(completeEmpty.card);

    const incompleteEmpty = assessLocaleJunitEvidence(
      input({ complete: false, reports: [], caseLinks: [], associations: [], attempts: [] }),
    );
    expect(incompleteEmpty.evidenceLevel).toBe('model_inferred');
    expect(incompleteEmpty.evidenceRefs).toEqual([]);
    expect(incompleteEmpty.card).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );
    expect(incompleteEmpty.summary).toBe(incompleteEmpty.card);
  });
});
