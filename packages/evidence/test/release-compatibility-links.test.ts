import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import {
  evaluateReleaseCompatibilityLinks,
  type ReleaseCompatibilityFinding,
} from '../src/release-compatibility-links.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding: ReleaseCompatibilityFinding = {
  findingId: 'finding-1',
  reviewedHead: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const identity = { name: 'upgrade', classname: 'migration', path: 'tests/migration.rs' };
const report = (status = '<failure/>', path = identity.path) =>
  normalizeJunit(
    Buffer.from(
      `<testsuite><testcase name="upgrade" classname="migration"${path ? ` file="${path}"` : ''}>${status}</testcase></testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
    [],
  );
const base = (
  options: Partial<Parameters<typeof evaluateReleaseCompatibilityLinks>[0]> = {},
): Parameters<typeof evaluateReleaseCompatibilityLinks>[0] => ({
  scope,
  reviewedHead: scope.headSha,
  findings: [finding],
  inventory: [{ reportId: 'report-a', scope }],
  reportCopies: [{ reportId: 'report-a', report: report() }],
  links: [{ reportId: 'report-a', findingId: finding.findingId, test: identity }],
  complete: true,
  ...options,
});

describe('ReleaseGuard compatibility links', () => {
  it('promotes only an exact linked failed case from its report identity', () => {
    const result = evaluateReleaseCompatibilityLinks(base());
    expect(result.findings[0]).toMatchObject({
      findingId: finding.findingId,
      evidenceLevel: 'test_reproduced',
      matches: [{ reportIndex: 0, testIndex: 0 }],
    });
  });

  it('does not borrow a same named failure from an unrelated report', () => {
    const result = evaluateReleaseCompatibilityLinks(
      base({
        inventory: [
          { reportId: 'pass', scope },
          { reportId: 'fail', scope },
        ],
        reportCopies: [
          { reportId: 'pass', report: report('') },
          { reportId: 'fail', report: report() },
        ],
        links: [{ reportId: 'pass', findingId: finding.findingId, test: identity }],
      }),
    );
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('requires current finding head and rejects duplicate links', () => {
    expect(() =>
      evaluateReleaseCompatibilityLinks(
        base({
          findings: [{ ...finding, reviewedHead: 'b'.repeat(40) }],
        }),
      ),
    ).toThrow();
    expect(() =>
      evaluateReleaseCompatibilityLinks(base({ links: [...base().links, ...base().links] })),
    ).toThrow();
  });

  it('does not resolve a missing report path or ambiguous repeated cases', () => {
    const noPath = report('', '');
    expect(
      evaluateReleaseCompatibilityLinks(
        base({
          reportCopies: [{ reportId: 'report-a', report: noPath }],
        }),
      ).findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
    const repeated = normalizeJunit(
      Buffer.from(
        '<testsuite><testcase name="upgrade" classname="migration" file="tests/migration.rs"><failure/></testcase><testcase name="upgrade" classname="migration" file="tests/migration.rs"><failure/></testcase></testsuite>',
      ),
      { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
      [],
    );
    expect(
      evaluateReleaseCompatibilityLinks(
        base({
          reportCopies: [{ reportId: 'report-a', report: repeated }],
        }),
      ).findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
  });

  it.each(['', '<skipped/>', '<error/>'])('does not promote non-failure status %s', (status) => {
    expect(
      evaluateReleaseCompatibilityLinks(
        base({
          reportCopies: [{ reportId: 'report-a', report: report(status) }],
        }),
      ).findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
  });

  it('preserves stronger levels and incomplete/absent snapshot states', () => {
    const stronger = evaluateReleaseCompatibilityLinks(
      base({
        findings: [{ ...finding, evidenceLevel: 'runtime_verified' }],
      }),
    );
    expect(stronger.findings[0]?.evidenceLevel).toBe('runtime_verified');
    expect(
      evaluateReleaseCompatibilityLinks(base({ complete: false })).findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
    expect(
      evaluateReleaseCompatibilityLinks(base({ inventory: [], reportCopies: [], links: [] })).card,
    ).toBe('No ReleaseGuard CI evidence available.');
    expect(
      evaluateReleaseCompatibilityLinks(
        base({ inventory: [], reportCopies: [], links: [], complete: false }),
      ).card,
    ).toBe('ReleaseGuard CI evidence availability is unknown.');
  });
});
