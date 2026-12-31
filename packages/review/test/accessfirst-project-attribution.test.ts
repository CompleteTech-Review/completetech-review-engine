import { describe, expect, it } from 'vitest';
import { assessAccessFirstPlaywrightProject } from '../src/index.js';

const scope = { installationId: 41, repositoryId: 73, headSha: 'a'.repeat(40) };
const finding = {
  ...scope,
  rule: 'keyboard/no-trap',
  target: 'src/dialog.tsx:dialog',
  findingType: 'keyboard' as const,
  evidenceLevel: 'model_inferred' as const,
  evidence: { source: 'model' as const, tier: 0 as const },
};
const report = (
  id: string,
  outcome: 'failed' | 'passed' = 'failed',
  overrides: Record<string, unknown> = {},
) => ({
  id,
  ...scope,
  cases: [{ index: 4, outcome, failureText: 'not used for attribution' }],
  ...overrides,
});
const association = (reportId: string) => ({
  reportId,
  caseIndex: 4,
  rule: finding.rule,
  target: finding.target,
  verified: true as const,
});
const owner = (reportId: string, project: string, overrides: Record<string, unknown> = {}) => ({
  reportId,
  project,
  ...scope,
  verified: true as const,
  ...overrides,
});
const inventory = (options: Record<string, unknown> = {}) => ({
  scope,
  finding,
  complete: true,
  reports: [report('chromium-report'), report('firefox-report', 'passed')],
  associations: [association('chromium-report'), association('firefox-report')],
  ...options,
});
const attribution = (options: Record<string, unknown> = {}) => ({
  complete: true,
  reports: [owner('chromium-report', 'chromium'), owner('firefox-report', 'firefox')],
  ...options,
});
const assess = (
  project: string,
  input: unknown = inventory(),
  projectAttribution: unknown = attribution(),
) => assessAccessFirstPlaywrightProject(input, project, projectAttribution);

describe('AccessFirst Playwright project attribution', () => {
  it('uses the expected project when other projects share rule, target, and case index', () => {
    const chromium = assess('chromium');
    const firefox = assess('firefox');
    expect(chromium.evidenceLevel).toBe('test_reproduced');
    expect(firefox.evidenceLevel).toBe('model_inferred');
    expect(firefox.card).toContain('No matching CI evidence');
  });

  it('does not promote a report with missing project attribution', () => {
    const result = assess(
      'chromium',
      inventory({ reports: [report('unattributed')], associations: [association('unattributed')] }),
      { complete: false, reports: [] },
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.card).toContain('reports were available');
    expect(result.card).toContain('attribution');
    expect(result.summary).toBe(result.card);
  });

  it('preserves ambiguity when a report ID is reused across projects', () => {
    const duplicate = report('reused-report');
    const result = assess(
      'chromium',
      inventory({
        reports: [duplicate, { ...duplicate, cases: [{ index: 4, outcome: 'passed' }] }],
        associations: [association('reused-report')],
      }),
      attribution({
        reports: [owner('reused-report', 'chromium'), owner('reused-report', 'firefox')],
      }),
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.card).toContain('duplicate report IDs');
    expect(result.summary).toBe(result.card);
  });

  it('keeps unrelated available evidence distinct from absent and incomplete discovery', () => {
    const otherProject = assess(
      'chromium',
      inventory({
        reports: [report('firefox-report', 'passed')],
        associations: [association('firefox-report')],
      }),
      attribution({ reports: [owner('firefox-report', 'firefox')] }),
    );
    expect(otherProject.card).toContain('available for other projects');
    expect(otherProject.card).not.toContain('No Playwright CI evidence was available');
    expect(otherProject.summary).toBe(otherProject.card);

    const incomplete = assess(
      'chromium',
      inventory({
        complete: false,
        reports: [report('firefox-report', 'passed')],
        associations: [association('firefox-report')],
      }),
      attribution({ reports: [owner('firefox-report', 'firefox')] }),
    );
    expect(incomplete.card).toContain('discovery is incomplete');
    expect(incomplete.card).toContain('other or unattributed projects');
    expect(incomplete.summary).toBe(incomplete.card);

    const absent = assess(
      'chromium',
      inventory({ complete: true, reports: [], associations: [] }),
      attribution({ complete: true, reports: [] }),
    );
    expect(absent.card).toBe('No Playwright CI evidence was available for AccessFirst.');
    expect(absent.summary).toBe(absent.card);
  });

  it('validates repository, head, owner, and association bindings before filtering', () => {
    expect(() =>
      assess(
        'chromium',
        inventory({ reports: [report('other-project', 'passed', { headSha: 'b'.repeat(40) })] }),
        attribution({ reports: [owner('other-project', 'firefox')] }),
      ),
    ).toThrow('AccessFirst Playwright JUnit scope mismatch');
    expect(() =>
      assess(
        'chromium',
        inventory({ reports: [report('other-project')] }),
        attribution({ reports: [owner('other-project', 'firefox', { repositoryId: 99 })] }),
      ),
    ).toThrow('project attribution scope mismatch');
    expect(() =>
      assess('chromium', inventory({ associations: [association('missing-report')] })),
    ).toThrow('association references an unknown report');
    expect(() =>
      assess('chromium', inventory({ reports: [report('unowned')] }), {
        complete: true,
        reports: [],
      }),
    ).toThrow('Complete AccessFirst project attribution must identify every report');
    expect(() =>
      assess(
        'chromium',
        inventory({
          reports: [report('other-project', 'passed')],
          associations: [{ ...association('other-project'), caseIndex: 99 }],
        }),
        attribution({ reports: [owner('other-project', 'firefox')] }),
      ),
    ).toThrow('association references an unknown case');
  });

  it('preserves stronger existing evidence', () => {
    const result = assess(
      'chromium',
      inventory({
        finding: {
          ...finding,
          evidenceLevel: 'test_reproduced',
          evidence: { source: 'test' as const, tier: 1 as const },
        },
      }),
    );
    expect(result.evidenceLevel).toBe('test_reproduced');
  });
});
