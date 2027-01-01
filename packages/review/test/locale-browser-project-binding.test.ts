import { describe, expect, it } from 'vitest';
import { assessLocaleBrowserProjectBinding } from '../src/locale-browser-project-binding.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const projectOwnership = [
  { ...scope, project: 'chromium' },
  { ...scope, project: 'firefox' },
];
const association = (project: string, overrides: Record<string, unknown> = {}) => ({
  ...scope,
  project,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  findingId: finding.id,
  source: 'test' as const,
  evidenceRef: `${project}-evidence`,
  ...overrides,
});
const attempt = (project: string, overrides: Record<string, unknown> = {}) => ({
  ...scope,
  project,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  attemptId: 'same-attempt',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'same-attempt',
  ...overrides,
});
const observation = (project: string, overrides: Record<string, unknown> = {}) => ({
  ...scope,
  project,
  caseId: 'same-case',
  tool: 'playwright-pseudolocalization' as const,
  locale: 'en-XA',
  direction: 'ltr' as const,
  attemptId: 'same-attempt',
  outcome: 'reproduced' as const,
  ...overrides,
});
const input = (changes: Record<string, unknown> = {}) => ({
  scope,
  finding,
  projectOwnership,
  requestedProject: 'chromium',
  complete: true,
  associations: [association('chromium')],
  attempts: [attempt('chromium')],
  observations: [observation('chromium')],
  ...changes,
});

describe('LocaleGuard browser project binding', () => {
  it('keeps same case and attempt identifiers isolated by selected project', () => {
    const result = assessLocaleBrowserProjectBinding(
      input({
        associations: [association('chromium'), association('firefox')],
        attempts: [attempt('chromium'), attempt('firefox')],
        observations: [
          observation('chromium', { outcome: 'reproduced' }),
          observation('firefox', { outcome: 'passed' }),
        ],
      }),
    );
    expect(result.evidenceRefs).toEqual(['chromium-evidence']);
    expect(result.evidenceLevel).toBe('test_reproduced');
    const other = assessLocaleBrowserProjectBinding(
      input({
        requestedProject: 'firefox',
        associations: [
          association('chromium'),
          association('firefox', { evidenceRef: 'firefox-evidence' }),
        ],
        attempts: [attempt('chromium'), attempt('firefox')],
        observations: [observation('chromium'), observation('firefox', { outcome: 'passed' })],
      }),
    );
    expect(other.evidenceRefs).toEqual([]);
    expect(other.evidenceLevel).toBe('model_inferred');
    expect(other.card).toContain('CI evidence is available');
  });

  it('keeps pseudo-localization and RTL cases distinct inside a project', () => {
    const rtl = {
      caseId: 'same-case',
      tool: 'playwright-rtl-tests',
      locale: 'ar-SA',
      direction: 'rtl',
    };
    const result = assessLocaleBrowserProjectBinding(
      input({
        associations: [
          association('chromium'),
          association('chromium', { ...rtl, evidenceRef: 'rtl-evidence' }),
        ],
        attempts: [
          attempt('chromium'),
          attempt('chromium', { ...rtl, attemptId: 'rtl-attempt', finalAttemptId: 'rtl-attempt' }),
        ],
        observations: [
          observation('chromium'),
          observation('chromium', { ...rtl, attemptId: 'rtl-attempt', outcome: 'reproduced' }),
        ],
      }),
    );
    expect(result.evidenceRefs).toEqual(['chromium-evidence', 'rtl-evidence']);
  });

  it('rejects missing or ambiguous trusted project ownership', () => {
    expect(() =>
      assessLocaleBrowserProjectBinding(
        input({ projectOwnership: [{ ...scope, project: 'firefox' }] }),
      ),
    ).toThrow();
    expect(() =>
      assessLocaleBrowserProjectBinding(
        input({ projectOwnership: [...projectOwnership, { ...scope, project: 'chromium' }] }),
      ),
    ).toThrow();
    expect(() =>
      assessLocaleBrowserProjectBinding(input({ requestedProject: 'webkit' })),
    ).toThrow();
  });

  it('rejects stale scope across ownership, associations, attempts, and observations', () => {
    const stale = { headSha: 'b'.repeat(40) };
    for (const changes of [
      { projectOwnership: [{ ...scope, project: 'chromium', ...stale }] },
      { associations: [association('chromium', stale)] },
      { attempts: [attempt('chromium', stale)] },
      { observations: [observation('chromium', stale)] },
    ]) {
      expect(() => assessLocaleBrowserProjectBinding(input(changes))).toThrow();
    }
    for (const changes of [
      { projectOwnership: [{ ...scope, project: 'chromium', installationId: 3 }] },
      { associations: [association('chromium', { repositoryId: 3 })] },
      { attempts: [attempt('chromium', { installationId: 3 })] },
      { observations: [observation('chromium', { repositoryId: 3 })] },
    ]) {
      expect(() => assessLocaleBrowserProjectBinding(input(changes))).toThrow();
    }
  });

  it('derives availability only from records in the requested project', () => {
    const result = assessLocaleBrowserProjectBinding(
      input({
        requestedProject: 'chromium',
        associations: [],
        attempts: [],
        observations: [observation('firefox')],
      }),
    );
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toBe('No CI evidence is available for this review.');
  });

  it('does not promote a stale report from an earlier attempt', () => {
    const result = assessLocaleBrowserProjectBinding(
      input({
        attempts: [
          attempt('chromium', {
            attemptId: 'old',
            attemptNumber: 1,
            attemptCount: 2,
            finalAttemptId: 'new',
          }),
          attempt('chromium', {
            attemptId: 'new',
            attemptNumber: 2,
            attemptCount: 2,
            finalAttemptId: 'new',
          }),
        ],
        observations: [observation('chromium', { attemptId: 'old' })],
      }),
    );
    expect(result.evidenceRefs).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
