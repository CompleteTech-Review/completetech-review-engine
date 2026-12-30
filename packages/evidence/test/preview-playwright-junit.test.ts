import { describe, expect, it } from 'vitest';
import { normalizePreviewPlaywrightJunit } from '../src/preview-playwright-junit.js';

const scope = { installationId: 17, repositoryId: 29, headSha: 'a'.repeat(40) };
const target = { confirmed: true as const, ...scope, previewId: 'preview-4' };
const provenance = { toolName: 'playwright', toolVersion: '1.52.0', tier: 2 as const };

function adapt(xml: string, extra: Record<string, unknown> = {}) {
  return normalizePreviewPlaywrightJunit({
    reportBytes: Buffer.from(xml),
    target,
    reviewedScope: scope,
    provenance,
    changedFiles: [],
    execution: 'completed',
    ...extra,
  } as Parameters<typeof normalizePreviewPlaywrightJunit>[0]);
}

describe('offline preview Playwright JUnit adapter', () => {
  it('preserves case order, project suites, and mixed outcomes without exposing messages', () => {
    const result = adapt(
      '<testsuites><testsuite name="chromium"><testcase classname="desktop" name="same"><failure message="private failure">secret</failure></testcase><testcase classname="desktop" name="skip"><skipped message="private skip"/></testcase></testsuite><testsuite name="webkit"><testcase classname="mobile" name="same"><error message="private error"/></testcase><testcase classname="mobile" name="ok"/></testsuite></testsuites>',
    );
    expect(result.execution).toBe('completed');
    expect(result.status).toBe('failed');
    expect(result.cases.map(({ name, classname, status }) => [name, classname, status])).toEqual([
      ['same', 'desktop', 'failed'],
      ['skip', 'desktop', 'skipped'],
      ['same', 'mobile', 'error'],
      ['ok', 'mobile', 'passed'],
    ]);
    expect(result.summary).toEqual({ tests: 4, passed: 1, failed: 1, error: 1, skipped: 1 });
    expect(JSON.stringify(result)).not.toMatch(/private|secret/);
  });

  it('rejects a missing target before parsing report bytes', () => {
    expect(() => adapt('<broken', { target: undefined })).toThrow('invalid_input');
  });

  it('rejects stale or mismatched target identity before parsing report bytes', () => {
    expect(() => adapt('<broken', { target: { ...target, headSha: 'b'.repeat(40) } })).toThrow(
      'invalid_input',
    );
    expect(() =>
      adapt('<broken', { reviewedScope: { ...scope, headSha: 'b'.repeat(40) } }),
    ).toThrow('invalid_input');
  });

  it('rejects truncated JUnit instead of returning a passing projection', () => {
    expect(() => adapt('<testsuite><testcase name="unfinished" /></testsuite')).toThrow();
  });

  it('keeps interrupted execution incomplete even when every reported case passed', () => {
    const result = adapt('<testsuite><testcase name="partial pass"/></testsuite>', {
      execution: 'interrupted',
    });
    expect(result.execution).toBe('interrupted');
    expect(result.status).toBe('incomplete');
    expect(result.summary.passed).toBe(1);
  });

  it('requires independently supplied Tier 2 provenance', () => {
    expect(() =>
      adapt('<testsuite><testcase name="ok"/></testsuite>', {
        provenance: { ...provenance, tier: 1 },
      }),
    ).toThrow('invalid_provenance');
  });
});
