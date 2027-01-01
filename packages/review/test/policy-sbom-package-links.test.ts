import { describe, expect, it } from 'vitest';
import { assessPolicySbomPackageLinks } from '../src/policy-sbom-package-links.js';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const finding = {
  id: 'license-policy',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool',
} as const;
const report = {
  ...scope,
  reportRef: 'sbom:build-42',
  packages: [
    { name: 'example', version: '1.0.0', status: 'normalized' },
    { name: 'example', version: '2.0.0', status: 'unknown' },
    { name: 'repeat', version: '3.0.0', status: 'normalized' },
    { name: 'repeat', version: '3.0.0', status: 'normalized' },
  ],
};
const link = {
  ...scope,
  findingId: finding.id,
  packageName: 'example',
  packageVersion: '1.0.0',
  reportRef: report.reportRef,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
} as const;
const assess = (overrides: Record<string, unknown> = {}) =>
  assessPolicySbomPackageLinks({
    scope,
    findings: [finding],
    reports: [report],
    links: [link],
    complete: true,
    ...overrides,
  });

describe('PolicyAudit SBOM package links', () => {
  it('requires exact package version and report identity before promoting a finding', () => {
    const result = assess({
      links: [
        link,
        { ...link, packageVersion: '2.0.0' },
        { ...link, packageVersion: '9.0.0' },
        { ...link, reportRef: 'other-report' },
      ],
    });
    expect(result.findings[0]).toMatchObject({
      id: finding.id,
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [report.reportRef],
      card: 'Matching CI evidence supports this finding.',
    });
    expect(result.summary).toBe('CI evidence is available for this review.');
  });

  it('deduplicates repeated package rows and repeated links without losing a distinct version', () => {
    const result = assess({ links: [link, link, { ...link, packageVersion: '2.0.0' }] });
    expect(result.findings[0]?.evidenceRefs).toEqual([report.reportRef]);
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('keeps package presence separate from an independently reproduced policy outcome', () => {
    for (const status of ['unknown', 'unsupported', 'conflict'] as const) {
      const packageReport = {
        ...report,
        packages: [{ name: 'example', version: '1.0.0', status }],
      };
      const result = assess({ reports: [packageReport], links: [] });
      expect(result.findings[0]).toMatchObject({
        evidenceLevel: 'static_tool',
        evidenceRefs: [],
        card: 'CI evidence is available, but none reproduces this finding.',
      });
      expect(result.summary).toBe('CI evidence is available for this review.');
    }
  });

  it('does not let unrelated license results or a stale report head support a finding', () => {
    const unrelated = { ...link, findingId: 'another-finding' };
    expect(assess({ links: [unrelated] }).findings[0]).toMatchObject({
      evidenceLevel: 'static_tool',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
    });
    expect(() => assess({ reports: [{ ...report, headSha: 'b'.repeat(40) }] })).toThrow(
      'scope mismatch',
    );
  });

  it('distinguishes complete empty discovery from unavailable discovery', () => {
    const empty = { scope, findings: [], reports: [], links: [], complete: true };
    expect(assessPolicySbomPackageLinks(empty).summary).toBe(
      'No CI evidence is available for this review.',
    );
    expect(assessPolicySbomPackageLinks({ ...empty, complete: false }).summary).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );
  });

  it('rejects stale links and inconsistent outcome levels', () => {
    expect(() => assess({ links: [{ ...link, headSha: 'b'.repeat(40) }] })).toThrow(
      'scope mismatch',
    );
    expect(() =>
      assess({ links: [{ ...link, source: 'runtime', evidenceLevel: 'test_reproduced' }] }),
    ).toThrow();
  });
});
