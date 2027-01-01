import { describe, expect, it } from 'vitest';
import {
  assessArchUnitReportRoster,
  type ArchUnitReportRosterSnapshot,
} from '../src/archunit-report-roster.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const rule = { classname: 'com.example.ArchitectureTest', name: 'layers' };
const failure = `<testcase classname="${rule.classname}" name="${rule.name}"><failure message="violation"/></testcase>`;
const passing = `<testcase classname="${rule.classname}" name="${rule.name}"/>`;

function report(module: string, artifactId: string, body: string) {
  return {
    ...scope,
    attribution: { module, artifactId },
    evidence: normalizeJunit(
      Buffer.from(`<testsuite>${body}</testsuite>`),
      { toolName: 'archunit', toolVersion: '1.3.0', tier: 1 },
      [],
    ),
  };
}

function snapshot(
  overrides: Partial<ArchUnitReportRosterSnapshot> = {},
): ArchUnitReportRosterSnapshot {
  return {
    scope,
    complete: true,
    expectedRoster: [
      { module: 'billing', artifactId: 'billing-1' },
      { module: 'orders', artifactId: 'orders-1' },
    ],
    reports: [report('orders', 'orders-1', failure), report('billing', 'billing-1', passing)],
    expectedModule: 'billing',
    rule,
    ...overrides,
  };
}

describe('assessArchUnitReportRoster', () => {
  it('uses the independently rostered expected module alone for rule reproduction', () => {
    const input = snapshot({
      reports: [report('orders', 'orders-1', passing), report('billing', 'billing-1', failure)],
    });
    expect(assessArchUnitReportRoster(input)).toMatchObject({
      state: 'matched',
      evidenceLevel: 'test_reproduced',
      module: 'billing',
      matchedArtifactIds: ['billing-1'],
    });
  });

  it('keeps a dropped sibling artifact unknown, preventing absence and promotion', () => {
    const missing = assessArchUnitReportRoster(
      snapshot({ reports: [report('billing', 'billing-1', passing)] }),
    );
    expect(missing).toMatchObject({
      state: 'unknown',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });
  });

  it('rejects swapped module assignments and unexpected artifact pairs', () => {
    expect(() =>
      assessArchUnitReportRoster(
        snapshot({
          reports: [report('billing', 'orders-1', failure), report('orders', 'billing-1', passing)],
        }),
      ),
    ).toThrow(NormalizationError);
    expect(() =>
      assessArchUnitReportRoster(snapshot({ reports: [report('other', 'extra-1', failure)] })),
    ).toThrow(NormalizationError);
  });

  it('treats a complete empty roster as confidently absent', () => {
    expect(assessArchUnitReportRoster(snapshot({ expectedRoster: [], reports: [] }))).toMatchObject(
      { state: 'absent', evidenceLevel: null, module: 'billing' },
    );
  });

  it('keeps same-named rules isolated by module and returns stable results for reordered inputs', () => {
    const input = snapshot({
      expectedRoster: [
        { module: 'zeta', artifactId: 'zeta-1' },
        { module: 'billing', artifactId: 'billing-2' },
        { module: 'alpha', artifactId: 'alpha-1' },
        { module: 'billing', artifactId: 'billing-1' },
      ],
      reports: [
        report('zeta', 'zeta-1', failure),
        report('billing', 'billing-2', passing),
        report('alpha', 'alpha-1', failure),
        report('billing', 'billing-1', failure),
      ],
    });
    const first = assessArchUnitReportRoster(input);
    const reversed = assessArchUnitReportRoster({
      ...input,
      expectedRoster: [...input.expectedRoster].reverse(),
      reports: [...input.reports].reverse(),
    });
    expect(first).toEqual(reversed);
    expect(first).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });
  });

  it('retains upstream incompleteness and rejects duplicate roster identities', () => {
    expect(assessArchUnitReportRoster(snapshot({ complete: false })).state).toBe('unknown');
    expect(() =>
      assessArchUnitReportRoster(
        snapshot({
          expectedRoster: [
            { module: 'billing', artifactId: 'billing-1' },
            ...snapshot().expectedRoster,
          ],
        }),
      ),
    ).toThrow(NormalizationError);
  });
});
