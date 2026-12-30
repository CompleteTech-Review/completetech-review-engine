import { describe, expect, it } from 'vitest';
import { assessLicenseFindingAttribution } from '../src/license-finding-attribution.js';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const normalized = {
  provenance: { origin: 'executed', tool: 'scanner', version: '1' },
  evidenceLevel: 'static_tool',
  packages: [
    { name: 'shared-package', version: '1.0.0', status: 'normalized' },
    { name: 'shared-package', version: '1.0.0', status: 'unknown' },
  ],
};
const report = (evidenceRef: string, filePath: string, controlId = 'LIC-1') => ({
  ...scope,
  evidenceRef,
  filePath,
  controlId,
  kind: 'ci-license-report',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
});
const finding = (
  id: string,
  controlId = 'LIC-1',
  evidenceRef = 'report-a',
  filePath = 'one/package.json',
) => ({
  ...scope,
  findingId: id,
  evidenceRef,
  filePath,
  controlId,
});
const make = (overrides: Record<string, unknown> = {}) =>
  assessLicenseFindingAttribution({
    scope,
    normalized,
    findings: [
      { id: 'finding-one', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
      { id: 'finding-two', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
    ],
    reportBindings: [
      report('report-a', 'one/package.json'),
      report('report-b', 'two/package.json'),
    ],
    findingBindings: [
      finding('finding-one'),
      finding('finding-two', 'LIC-1', 'report-b', 'two/package.json'),
    ],
    complete: true,
    additionalCiEvidenceAvailable: false,
    ...overrides,
  });

describe('PolicyAudit file level license attribution', () => {
  it('matches two files independently and preserves package observations separately', () => {
    const result = make();
    expect(result.findings).toMatchObject([
      { id: 'finding-one', evidenceLevel: 'test_reproduced', evidenceRefs: ['report-a'] },
      { id: 'finding-two', evidenceLevel: 'test_reproduced', evidenceRefs: ['report-b'] },
    ]);
    expect(result.packageObservations).toEqual([
      { name: 'shared-package', version: '1.0.0', status: 'normalized' },
      { name: 'shared-package', version: '1.0.0', status: 'unknown' },
    ]);
  });

  it('does not alias overlapping control names across files or accept partial bindings', () => {
    const wrongFile = make({
      findingBindings: [finding('finding-one', 'LIC-1', 'report-a', 'two/package.json')],
    });
    expect(wrongFile.findings[0]).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    const wrongControl = make({ findingBindings: [finding('finding-one', 'LIC-10')] });
    expect(wrongControl.findings[0]).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    expect(() =>
      make({
        findingBindings: [(({ controlId: _control, ...rest }) => rest)(finding('finding-one'))],
      }),
    ).toThrow();
  });

  it('rejects stale scope and incomplete required scope fields', () => {
    expect(() =>
      make({
        reportBindings: [
          report('old', 'one/package.json') && {
            ...report('old', 'one/package.json'),
            headSha: 'b'.repeat(40),
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      make({ findingBindings: [{ ...finding('finding-one'), repositoryId: undefined }] }),
    ).toThrow();
  });

  it('fails closed on conflicting duplicate report or finding references', () => {
    const conflictingReport = make({
      reportBindings: [
        report('report-a', 'one/package.json'),
        report('report-a', 'two/package.json'),
      ],
    });
    expect(conflictingReport.findings[0]).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    const conflictingFinding = make({
      findingBindings: [finding('finding-one'), finding('finding-two')],
    });
    expect(conflictingFinding.findings.every((item) => item.evidenceRefs.length === 0)).toBe(true);
  });

  it('keeps assessor ranking and no CI wording for trusted matches and empty snapshots', () => {
    const runtime = make({
      reportBindings: [
        {
          ...report('report-a', 'one/package.json'),
          tier: 2,
          source: 'runtime',
          evidenceLevel: 'runtime_verified',
        },
      ],
      findingBindings: [finding('finding-one')],
      findings: [{ id: 'finding-one', headSha: scope.headSha, evidenceLevel: 'model_inferred' }],
    });
    expect(runtime.findings[0]!.evidenceLevel).toBe('runtime_verified');
    const none = make({
      reportBindings: [],
      findingBindings: [],
      additionalCiEvidenceAvailable: false,
    });
    expect(none.findings[0]!.card).toBe('No CI evidence is available for this review.');
    const unknown = make({ reportBindings: [], findingBindings: [], complete: false });
    expect(unknown.findings[0]!.card).toContain('CI evidence availability is unknown.');
  });
});
