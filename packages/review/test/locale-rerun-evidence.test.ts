import { describe, expect, it } from 'vitest';
import { assessLocaleRerunEvidence } from '../src/locale-rerun-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const binding = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  findingId: finding.id,
  source: 'test' as const,
  evidenceRef: 'pseudo-evidence',
  ...overrides,
});
const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  attemptId: 'a1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'a1',
  ...overrides,
});
const observation = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  attemptId: 'a1',
  outcome: 'reproduced' as const,
  ...overrides,
});
const input = (changes: Record<string, unknown> = {}) => ({
  scope,
  finding,
  complete: true,
  associations: [binding()],
  attempts: [attempt()],
  observations: [observation()],
  ...changes,
});

describe('LocaleGuard rerun evidence', () => {
  it('uses the final trusted attempt independent of arrival order', () => {
    const attempts = [
      attempt({ attemptId: 'a2', attemptNumber: 2, attemptCount: 2, finalAttemptId: 'a2' }),
      attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
    ];
    const observations = [observation({ attemptId: 'a1' }), observation({ attemptId: 'a2' })];
    for (const order of [attempts, [...attempts].reverse()]) {
      const result = assessLocaleRerunEvidence(input({ attempts: order, observations }));
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.evidenceRefs).toEqual(['pseudo-evidence']);
      expect(result.card).toContain('Matching CI evidence');
      expect(result.summary).toBe(result.card);
    }
  });

  it('does not promote a stale failure when its final rerun passed or has no observation', () => {
    const attempts = [
      attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
      attempt({ attemptId: 'a2', attemptNumber: 2, attemptCount: 2, finalAttemptId: 'a2' }),
    ];
    const staleFailure = observation({ attemptId: 'a1', outcome: 'reproduced' });
    for (const observations of [
      [staleFailure, observation({ attemptId: 'a2', outcome: 'passed' })],
      [staleFailure],
    ]) {
      const result = assessLocaleRerunEvidence(input({ attempts, observations }));
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toContain('none reproduces');
      expect(result.summary).toBe(result.card);
    }
  });

  it('keeps locales, directions and tool identities separate when case names repeat', () => {
    const bindings = [
      binding(),
      binding({
        locale: 'ar-SA',
        direction: 'rtl',
        tool: 'playwright-rtl-tests',
        evidenceRef: 'rtl',
      }),
    ];
    const attempts = [
      attempt({ attemptId: 'pseudo-1', finalAttemptId: 'pseudo-1', locale: 'en-XA' }),
      attempt({
        attemptId: 'rtl-1',
        finalAttemptId: 'rtl-1',
        locale: 'ar-SA',
        direction: 'rtl',
        tool: 'playwright-rtl-tests',
      }),
    ];
    const observations = [
      observation({ attemptId: 'pseudo-1' }),
      observation({
        attemptId: 'rtl-1',
        locale: 'ar-SA',
        direction: 'rtl',
        tool: 'playwright-rtl-tests',
      }),
    ];
    const result = assessLocaleRerunEvidence(
      input({ associations: bindings, attempts, observations }),
    );
    expect(result.evidenceRefs).toEqual(['pseudo-evidence', 'rtl']);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.summary).toContain('Matching CI evidence');
  });

  it('rejects stale scope and ambiguous or incomplete final attempt inventories', () => {
    expect(() =>
      assessLocaleRerunEvidence(input({ attempts: [attempt({ headSha: 'b'.repeat(40) })] })),
    ).toThrow();
    expect(() =>
      assessLocaleRerunEvidence(
        input({
          attempts: [
            attempt({ attemptCount: 2 }),
            attempt({ attemptId: 'a2', attemptNumber: 2, attemptCount: 2, finalAttemptId: 'a1' }),
          ],
        }),
      ),
    ).toThrow();
    expect(() =>
      assessLocaleRerunEvidence(input({ attempts: [attempt({ attemptCount: 2 })] })),
    ).toThrow();
  });

  it('reports a complete empty snapshot plainly in both card and summary', () => {
    const result = assessLocaleRerunEvidence(
      input({ associations: [], attempts: [], observations: [] }),
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toBe('No CI evidence is available for this review.');
    expect(result.summary).toBe(result.card);
  });

  it('reports unbound snapshot records as available without promoting the finding', () => {
    const snapshots = [
      {
        associations: [binding({ findingId: 'finding-2' })],
        attempts: [attempt()],
        observations: [observation()],
      },
      {
        associations: [binding(), binding({ evidenceRef: 'other' })],
        attempts: [attempt()],
        observations: [observation()],
      },
      { associations: [binding()], attempts: [], observations: [] },
      { associations: [], attempts: [attempt()], observations: [] },
      { associations: [], attempts: [], observations: [observation()] },
    ];
    for (const snapshot of snapshots) {
      for (const complete of [true, false]) {
        const result = assessLocaleRerunEvidence(input({ ...snapshot, complete }));
        const message =
          'CI evidence is available, but none reproduces this finding.' +
          (complete ? '' : ' The snapshot is incomplete.');
        expect(result.evidenceLevel).toBe('model_inferred');
        expect(result.evidenceRefs).toEqual([]);
        expect(result.card).toBe(message);
        expect(result.summary).toBe(message);
      }
    }
  });

  it('reports an incomplete empty snapshot as unknown', () => {
    const result = assessLocaleRerunEvidence(
      input({ associations: [], attempts: [], observations: [], complete: false }),
    );
    expect(result.card).toBe('CI evidence availability is unknown. The snapshot is incomplete.');
    expect(result.summary).toBe(result.card);
  });
});
