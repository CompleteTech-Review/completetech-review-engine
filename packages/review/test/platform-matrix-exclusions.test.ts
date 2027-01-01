import { describe, expect, it } from 'vitest';
import { assessPlatformMatrixExclusions } from '../src/platform-matrix-exclusions.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-platform', headSha: scope.headSha, evidenceLevel: 'static_tool' };
const chromeLinux = { browser: 'chromium', operatingSystem: 'ubuntu-24.04' };
const firefoxLinux = { browser: 'firefox', operatingSystem: 'ubuntu-24.04' };
const safariMac = { browser: 'webkit', operatingSystem: 'macos-15' };
const job = (jobId: string, combination: typeof chromeLinux) => ({ jobId, combination });
const observation = (
  jobId: string,
  conclusion: 'success' | 'failure' | 'skipped' | 'cancelled',
  evidenceRef = `${jobId}-ref`,
) => ({
  jobId,
  headSha: scope.headSha,
  conclusion,
  evidenceRef,
  verified: true,
});
const association = (jobId: string, combination: typeof chromeLinux) => ({
  jobId,
  combination,
  findingId: finding.id,
  verified: true,
});
const base = (overrides: Record<string, unknown> = {}) => ({
  scope,
  finding,
  approved: [chromeLinux, firefoxLinux],
  exclusions: [],
  complete: true,
  expandedJobs: [job('chrome-job', chromeLinux), job('firefox-job', firefoxLinux)],
  observations: [observation('chrome-job', 'success'), observation('firefox-job', 'success')],
  associations: [],
  ...overrides,
});

describe('assessPlatformMatrixExclusions', () => {
  it('keeps explicit exclusions and unexpected expanded jobs distinct from approved coverage', () => {
    const result = assessPlatformMatrixExclusions(
      base({
        approved: [chromeLinux],
        exclusions: [{ ...safariMac, reason: 'runner is not part of this review' }],
        expandedJobs: [job('chrome-job', chromeLinux), job('extra-job', firefoxLinux)],
        observations: [observation('chrome-job', 'success'), observation('extra-job', 'failure')],
      }),
    );
    expect(result.excluded).toEqual([
      { ...safariMac, reason: 'runner is not part of this review' },
    ]);
    expect(result.covered).toEqual([chromeLinux]);
    expect(result.unexpectedJobs).toEqual(['extra-job']);
    expect(result.complete).toBe(true);
  });

  it('keeps skipped, cancelled, and missing combinations separately visible', () => {
    const result = assessPlatformMatrixExclusions(
      base({
        approved: [chromeLinux, firefoxLinux, safariMac],
        expandedJobs: [
          job('chrome-job', chromeLinux),
          job('firefox-job', firefoxLinux),
          job('safari-job', safariMac),
        ],
        observations: [
          observation('chrome-job', 'skipped'),
          observation('firefox-job', 'cancelled'),
        ],
      }),
    );
    expect(result.skipped).toEqual([chromeLinux]);
    expect(result.cancelled).toEqual([firefoxLinux]);
    expect(result.missing).toEqual([safariMac]);
    expect(result.complete).toBe(false);
    expect(result.card).toContain('incomplete');
  });

  it('does not conflate identical job display labels across distinct browser and OS axes', () => {
    const result = assessPlatformMatrixExclusions(
      base({
        approved: [chromeLinux, { browser: 'chromium', operatingSystem: 'windows-2025' }],
        expandedJobs: [
          job('linux-123', chromeLinux),
          job('win-456', { browser: 'chromium', operatingSystem: 'windows-2025' }),
        ],
        observations: [observation('linux-123', 'success'), observation('win-456', 'skipped')],
      }),
    );
    expect(result.covered).toEqual([chromeLinux]);
    expect(result.skipped).toEqual([{ browser: 'chromium', operatingSystem: 'windows-2025' }]);
  });

  it('marks conflicting duplicate observations ambiguous and refuses their finding evidence', () => {
    const result = assessPlatformMatrixExclusions(
      base({
        approved: [chromeLinux],
        expandedJobs: [job('chrome-job', chromeLinux)],
        observations: [
          observation('chrome-job', 'failure', 'fail-ref'),
          observation('chrome-job', 'success', 'pass-ref'),
        ],
        associations: [association('chrome-job', chromeLinux)],
      }),
    );
    expect(result.ambiguous).toEqual([chromeLinux]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.complete).toBe(false);
  });

  it('leaves missing CI visible and promotes only a verified matching job on the current head', () => {
    const missing = assessPlatformMatrixExclusions(
      base({
        approved: [chromeLinux],
        expandedJobs: [job('chrome-job', chromeLinux)],
        observations: [],
      }),
    );
    expect(missing.missing).toEqual([chromeLinux]);
    expect(missing.card).toContain('unknown');

    const matched = assessPlatformMatrixExclusions(
      base({
        approved: [chromeLinux],
        expandedJobs: [job('chrome-job', chromeLinux)],
        observations: [observation('chrome-job', 'failure', 'actions-fail-1')],
        associations: [association('chrome-job', chromeLinux)],
      }),
    );
    expect(matched.evidenceLevel).toBe('test_reproduced');
    expect(matched.evidenceRefs).toEqual(['actions-fail-1']);
  });

  it('keeps an explicitly excluded approved combination unavailable and incomplete', () => {
    const result = assessPlatformMatrixExclusions(
      base({
        approved: [chromeLinux],
        exclusions: [{ ...chromeLinux, reason: 'repository support decision' }],
        expandedJobs: [job('chrome-job', chromeLinux)],
        observations: [observation('chrome-job', 'success')],
      }),
    );
    expect(result.excluded).toEqual([{ ...chromeLinux, reason: 'repository support decision' }]);
    expect(result.covered).toEqual([]);
    expect(result.complete).toBe(false);
  });

  it('rejects stale heads and duplicate approved combinations', () => {
    expect(() =>
      assessPlatformMatrixExclusions(
        base({
          observations: [{ ...observation('chrome-job', 'failure'), headSha: 'b'.repeat(40) }],
        }),
      ),
    ).toThrow('scope mismatch');
    expect(() =>
      assessPlatformMatrixExclusions(base({ approved: [chromeLinux, chromeLinux] })),
    ).toThrow('distinct');
  });
});
