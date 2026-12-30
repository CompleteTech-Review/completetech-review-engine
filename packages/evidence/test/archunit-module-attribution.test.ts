import { describe, expect, it } from 'vitest';
import {
  assessArchUnitModuleEvidence,
  type ArchUnitModuleSnapshot,
} from '../src/archunit-module-attribution.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const rule = { classname: 'com.example.ArchitectureTest', name: 'layers' };

function makeReport(
  body: string,
  tier: 0 | 1 | 2 = 1,
  toolName = 'archunit',
  toolVersion = '1.3.0',
) {
  return normalizeJunit(
    Buffer.from(`<testsuite name="arch">${body}</testsuite>`),
    { toolName, toolVersion, tier },
    [],
  );
}

const failingCase = `<testcase classname="${rule.classname}" name="${rule.name}"><failure message="layer violation"/></testcase>`;
const passingCase = `<testcase classname="${rule.classname}" name="${rule.name}"/>`;
const skippedCase = `<testcase classname="${rule.classname}" name="${rule.name}"><skipped message="disabled"/></testcase>`;
const errorCase = `<testcase classname="${rule.classname}" name="${rule.name}"><error message="boom"/></testcase>`;

function attributedReport(
  module: string,
  artifactId: string,
  body: string,
  overrides: Partial<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    tier: 0 | 1 | 2;
    toolName: string;
  }> = {},
) {
  return {
    installationId: overrides.installationId ?? scope.installationId,
    repositoryId: overrides.repositoryId ?? scope.repositoryId,
    headSha: overrides.headSha ?? scope.headSha,
    attribution: { module, artifactId },
    evidence: makeReport(body, overrides.tier ?? 1, overrides.toolName ?? 'archunit'),
  };
}

function snapshot(overrides: Partial<ArchUnitModuleSnapshot> = {}): ArchUnitModuleSnapshot {
  return {
    scope,
    complete: true,
    expectedModule: 'billing',
    rule,
    reports: [
      attributedReport('orders', 'art-orders-1', passingCase),
      attributedReport('billing', 'art-billing-1', failingCase),
    ],
    ...overrides,
  };
}

describe('assessArchUnitModuleEvidence', () => {
  it('disambiguates a failing rule in the expected module from a passing namesake in another module', () => {
    const result = assessArchUnitModuleEvidence(snapshot());
    expect(result).toMatchObject({
      state: 'matched',
      evidenceLevel: 'test_reproduced',
      module: 'billing',
      matchedArtifactIds: ['art-billing-1'],
    });
    expect(result.message).toMatch(/matching ArchUnit test failed/i);
  });

  it('does not promote when the expected module passes while another module fails', () => {
    const result = assessArchUnitModuleEvidence(snapshot({ expectedModule: 'orders' }));
    expect(result).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      module: 'orders',
      matchedArtifactIds: [],
    });
    expect(result.message).toMatch(/no unambiguous matching/i);
    expect(result.message).not.toMatch(/no ci evidence/i);
  });

  it('supports Tier 2 ArchUnit JUnit reports for the expected module', () => {
    const result = assessArchUnitModuleEvidence(
      snapshot({
        reports: [
          attributedReport('orders', 'art-orders-1', passingCase, { tier: 2 }),
          attributedReport('billing', 'art-billing-2', failingCase, { tier: 2 }),
        ],
      }),
    );
    expect(result).toMatchObject({
      state: 'matched',
      evidenceLevel: 'test_reproduced',
      matchedArtifactIds: ['art-billing-2'],
    });
  });

  it('does not promote skipped or errored tests in the expected module', () => {
    for (const body of [skippedCase, errorCase]) {
      const result = assessArchUnitModuleEvidence(
        snapshot({ reports: [attributedReport('billing', 'art-billing-1', body)] }),
      );
      expect(result.state).toBe('unmatched');
      expect(result.evidenceLevel).toBeNull();
      expect(result.matchedArtifactIds).toEqual([]);
    }
  });

  it('preserves ambiguity within the same module across duplicate testcases or multiple artifacts', () => {
    const singleReportDuplicate = assessArchUnitModuleEvidence(
      snapshot({
        reports: [
          attributedReport('billing', 'art-billing-1', `${failingCase}${passingCase}`),
          attributedReport('orders', 'art-orders-1', passingCase),
        ],
      }),
    );
    expect(singleReportDuplicate).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });

    const multiReportDuplicate = assessArchUnitModuleEvidence(
      snapshot({
        reports: [
          attributedReport('billing', 'art-billing-1', failingCase),
          attributedReport('billing', 'art-billing-2', failingCase),
        ],
      }),
    );
    expect(multiReportDuplicate).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });
  });

  it('rejects duplicate artifact references with contradictory or repeated ownership', () => {
    expect(() =>
      assessArchUnitModuleEvidence(
        snapshot({
          reports: [
            attributedReport('orders', 'art-shared', passingCase),
            attributedReport('billing', 'art-shared', failingCase),
          ],
        }),
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      assessArchUnitModuleEvidence(
        snapshot({
          reports: [
            attributedReport('billing', 'art-dup', failingCase),
            attributedReport('billing', 'art-dup', passingCase),
          ],
        }),
      ),
    ).toThrow(NormalizationError);
  });

  it('keeps missing CI evidence distinct from unmatched evidence in state and message', () => {
    const noReports = assessArchUnitModuleEvidence(snapshot({ reports: [] }));
    expect(noReports).toMatchObject({
      state: 'absent',
      evidenceLevel: null,
      module: 'billing',
      matchedArtifactIds: [],
    });
    expect(noReports.message).toMatch(/no ci evidence/i);

    const missingModule = assessArchUnitModuleEvidence(
      snapshot({
        expectedModule: 'payments',
        reports: [
          attributedReport('orders', 'art-orders-1', passingCase),
          attributedReport('billing', 'art-billing-1', failingCase),
        ],
      }),
    );
    expect(missingModule).toMatchObject({
      state: 'absent',
      evidenceLevel: null,
      module: 'payments',
      matchedArtifactIds: [],
    });
    expect(missingModule.message).toMatch(/no ci evidence.*payments/i);
    expect(missingModule.message).not.toEqual(
      assessArchUnitModuleEvidence(snapshot({ expectedModule: 'orders' })).message,
    );
  });

  it('returns unknown for incomplete snapshots while still validating all reports', () => {
    const incomplete = assessArchUnitModuleEvidence(snapshot({ complete: false }));
    expect(incomplete).toMatchObject({
      state: 'unknown',
      evidenceLevel: null,
      module: 'billing',
      matchedArtifactIds: [],
    });
    expect(incomplete.message).toMatch(/unknown/i);

    expect(() =>
      assessArchUnitModuleEvidence(
        snapshot({
          complete: false,
          reports: [
            attributedReport('orders', 'art-stale', passingCase, { headSha: 'b'.repeat(40) }),
          ],
        }),
      ),
    ).toThrow(NormalizationError);
  });

  it('validates installation, repository, and head SHA before filtering to the expected module', () => {
    const badScopes = [
      { installationId: 99 },
      { repositoryId: 99 },
      { headSha: 'b'.repeat(40) },
    ] as const;

    for (const bad of badScopes) {
      expect(() =>
        assessArchUnitModuleEvidence(
          snapshot({
            reports: [
              // Invalid scope is in an unrelated module and must still be rejected.
              attributedReport('orders', 'art-orders-bad', passingCase, bad),
              attributedReport('billing', 'art-billing-1', failingCase),
            ],
          }),
        ),
      ).toThrow(NormalizationError);
    }
  });

  it('rejects Tier 0 or non-ArchUnit reports even in an unrelated module', () => {
    expect(() =>
      assessArchUnitModuleEvidence(
        snapshot({
          reports: [
            attributedReport('orders', 'art-orders-t0', passingCase, { tier: 0 }),
            attributedReport('billing', 'art-billing-1', failingCase),
          ],
        }),
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      assessArchUnitModuleEvidence(
        snapshot({
          reports: [
            attributedReport('orders', 'art-orders-tool', passingCase, { toolName: 'surefire' }),
            attributedReport('billing', 'art-billing-1', failingCase),
          ],
        }),
      ),
    ).toThrow(NormalizationError);
  });

  it('rejects invalid module or artifact identifiers', () => {
    const badIds = ['', '   ', ' billing', 'billing ', 'bad\nmodule', 'x'.repeat(257)];
    for (const bad of badIds) {
      expect(() => assessArchUnitModuleEvidence(snapshot({ expectedModule: bad }))).toThrow(
        NormalizationError,
      );
      expect(() =>
        assessArchUnitModuleEvidence(
          snapshot({ reports: [attributedReport(bad, 'art-1', failingCase)] }),
        ),
      ).toThrow(NormalizationError);
      expect(() =>
        assessArchUnitModuleEvidence(
          snapshot({ reports: [attributedReport('billing', bad, failingCase)] }),
        ),
      ).toThrow(NormalizationError);
    }
  });

  it('ignores untrusted module or artifact fields embedded inside the report XML', () => {
    const xmlWithSpoofedProperty = `
      <properties>
        <property name="module" value="billing"/>
        <property name="artifactId" value="spoofed"/>
      </properties>
      ${failingCase}
    `;
    const result = assessArchUnitModuleEvidence(
      snapshot({
        expectedModule: 'billing',
        reports: [attributedReport('orders', 'art-orders-real', xmlWithSpoofedProperty)],
      }),
    );
    expect(result).toMatchObject({
      state: 'absent',
      evidenceLevel: null,
      module: 'billing',
      matchedArtifactIds: [],
    });
  });

  it('enforces the total test case limit across all modules before filtering', () => {
    const cases = Array.from(
      { length: 10001 },
      (_, index) => `<testcase classname="c" name="t${index}"/>`,
    ).join('');
    expect(() =>
      assessArchUnitModuleEvidence(
        snapshot({
          reports: [
            attributedReport('orders', 'art-orders-big', cases),
            attributedReport('billing', 'art-billing-big', cases),
          ],
        }),
      ),
    ).toThrow(NormalizationError);
  });
});
