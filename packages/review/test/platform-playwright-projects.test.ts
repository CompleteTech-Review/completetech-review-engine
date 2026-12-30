import { describe, expect, it } from 'vitest';
import { assessPlatformPlaywrightProjects } from '../src/platform-playwright-projects.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-safari-submit',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};

function makeResult(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    project: 'chromium',
    testId: 'checkout/submit',
    title: 'submits checkout form',
    status: 'passed' as const,
    verified: true,
    evidenceRef: 'pw-ref-1',
    ...overrides,
  };
}

function makeAssociation(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    project: 'webkit',
    testId: 'checkout/submit',
    findingId: finding.id,
    verified: true,
    ...overrides,
  };
}

const base = {
  scope,
  finding,
  expectedProjects: ['chromium', 'webkit'],
  complete: true,
  associations: [makeAssociation()],
};

describe('assessPlatformPlaywrightProjects', () => {
  it('correlates the same test independently in two browser projects', () => {
    const result = assessPlatformPlaywrightProjects({
      ...base,
      results: [
        makeResult({ project: 'chromium', status: 'failed', evidenceRef: 'pw-chromium' }),
        makeResult({ project: 'webkit', status: 'passed', evidenceRef: 'pw-webkit' }),
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.executedProjects).toEqual(['chromium', 'webkit']);
  });

  it('does not treat a failed attempt followed by a successful retry as reproduction', () => {
    const result = assessPlatformPlaywrightProjects({
      ...base,
      expectedProjects: ['webkit'],
      results: [
        makeResult({ project: 'webkit', status: 'failed', evidenceRef: 'pw-attempt-1' }),
        makeResult({ project: 'webkit', status: 'passed', evidenceRef: 'pw-attempt-2' }),
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.repeatedResults).toMatchObject([{ project: 'webkit', conflict: true }]);
  });

  it('rejects results from a stale repository head', () => {
    expect(() =>
      assessPlatformPlaywrightProjects({
        ...base,
        results: [makeResult({ project: 'webkit', headSha: 'b'.repeat(40) })],
      }),
    ).toThrow('scope mismatch');
  });

  it('marks an absent expected project incomplete', () => {
    const result = assessPlatformPlaywrightProjects({
      ...base,
      results: [makeResult({ project: 'chromium' })],
    });

    expect(result.complete).toBe(false);
    expect(result.missingProjects).toEqual(['webkit']);
    expect(result.card).toContain('incomplete');
  });

  it('treats an empty collection as incomplete when every expected project is missing', () => {
    const result = assessPlatformPlaywrightProjects({ ...base, results: [] });

    expect(result.complete).toBe(false);
    expect(result.missingProjects).toEqual(['chromium', 'webkit']);
    expect(result.card).toContain('unknown');
    expect(result.card).toContain('incomplete');
  });

  it('distinguishes skipped projects from passing projects', () => {
    const result = assessPlatformPlaywrightProjects({
      ...base,
      expectedProjects: ['chromium', 'firefox', 'webkit'],
      results: [
        makeResult({ project: 'chromium', status: 'passed' }),
        makeResult({ project: 'firefox', status: 'skipped' }),
        makeResult({ project: 'webkit', status: 'failed' }),
      ],
    });

    expect(result.executedProjects).toEqual(['chromium', 'webkit']);
    expect(result.skippedProjects).toEqual(['firefox']);
    expect(result.missingProjects).toEqual([]);
    expect(result.complete).toBe(false);
  });

  it('accepts only verified test-level failures with a verified project and test association', () => {
    const result = assessPlatformPlaywrightProjects({
      ...base,
      expectedProjects: ['webkit'],
      associations: [makeAssociation({ project: 'webkit' })],
      results: [makeResult({ project: 'webkit', status: 'failed', evidenceRef: 'pw-failure' })],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['pw-failure']);
  });
});
