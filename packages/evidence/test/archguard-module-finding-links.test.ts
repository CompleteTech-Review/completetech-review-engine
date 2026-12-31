import { describe, expect, it } from 'vitest';
import { projectArchGuardModuleFindingLinks } from '../src/archguard-module-finding-links.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const HEAD = 'a'.repeat(40);
const STALE = 'b'.repeat(40);
const scope = { installationId: 1, repositoryId: 2, headSha: HEAD };
const rule = { classname: 'com.example.ArchTest', name: 'layers' };
const evidenceCeilings = {
  'dependency-violation': 'test_reproduced',
  'refactoring-recommendation': 'model_inferred',
} as const;

function report(module: string, artifactId: string, xml: string, headSha = HEAD) {
  return {
    ...scope,
    headSha,
    attribution: { module, artifactId },
    evidence: normalizeJunit(
      Buffer.from(xml),
      { toolName: 'archunit', toolVersion: '1.3.0', tier: 1 },
      [],
    ),
  };
}

const passing = '<testsuite><testcase classname="com.example.ArchTest" name="layers"/></testsuite>';
const failing =
  '<testsuite><testcase classname="com.example.ArchTest" name="layers"><failure/></testcase></testsuite>';

function finding(
  id: string,
  type: keyof typeof evidenceCeilings = 'dependency-violation',
  evidenceLevel:
    'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified' = 'static_tool',
) {
  return { id, headSha: HEAD, evidenceLevel, architecture: { type } } as const;
}

describe('projectArchGuardModuleFindingLinks', () => {
  it('uses independent module associations to keep duplicate rule names isolated and retains artifacts', () => {
    const result = projectArchGuardModuleFindingLinks({
      scope,
      complete: true,
      evidenceCeilings,
      reports: [
        report('orders', 'orders-junit', passing),
        report('billing', 'billing-junit', failing),
      ],
      findings: [finding('orders'), finding('billing', 'dependency-violation', 'model_inferred')],
      associations: [
        { findingId: 'orders', module: 'orders', rule },
        { findingId: 'billing', module: 'billing', rule },
      ],
    });

    expect(
      result.findings.map(({ finding: item, correlation, promoted, matchedArtifactIds }) => ({
        id: item.id,
        evidenceLevel: item.evidenceLevel,
        correlation,
        promoted,
        matchedArtifactIds,
      })),
    ).toEqual([
      {
        id: 'orders',
        evidenceLevel: 'static_tool',
        correlation: 'unmatched',
        promoted: false,
        matchedArtifactIds: [],
      },
      {
        id: 'billing',
        evidenceLevel: 'test_reproduced',
        correlation: 'matched',
        promoted: true,
        matchedArtifactIds: ['billing-junit'],
      },
    ]);
  });

  it('fails closed on duplicate attribution, stale scope, missing modules, and incomplete snapshots', () => {
    const association = [{ findingId: 'f', module: 'billing', rule }];
    const base = {
      scope,
      complete: true,
      evidenceCeilings,
      findings: [finding('f')],
      associations: association,
    };
    expect(() =>
      projectArchGuardModuleFindingLinks({
        ...base,
        reports: [report('billing', 'same', failing), report('orders', 'same', passing)],
      }),
    ).toThrow(NormalizationError);
    expect(() =>
      projectArchGuardModuleFindingLinks({
        ...base,
        reports: [report('orders', 'stale', failing, STALE)],
      }),
    ).toThrow(NormalizationError);

    const missing = projectArchGuardModuleFindingLinks({
      ...base,
      reports: [report('orders', 'orders-only', failing)],
    });
    expect(missing.findings[0]).toMatchObject({
      correlation: 'absent',
      promoted: false,
      matchedArtifactIds: [],
    });

    const incomplete = projectArchGuardModuleFindingLinks({
      ...base,
      complete: false,
      reports: [report('billing', 'billing-incomplete', failing)],
    });
    expect(incomplete.availability).toBe('unknown');
    expect(incomplete.findings[0]).toMatchObject({
      correlation: 'unknown',
      promoted: false,
      matchedArtifactIds: [],
    });
  });

  it('keeps duplicate associations conflicted and respects ceilings and already stronger evidence', () => {
    const result = projectArchGuardModuleFindingLinks({
      scope,
      complete: true,
      evidenceCeilings,
      reports: [report('billing', 'billing-junit', failing)],
      findings: [
        finding('duplicate'),
        finding('capped', 'refactoring-recommendation', 'model_inferred'),
        finding('stronger', 'dependency-violation', 'runtime_verified'),
      ],
      associations: [
        { findingId: 'duplicate', module: 'billing', rule },
        { findingId: 'duplicate', module: 'billing', rule },
        { findingId: 'capped', module: 'billing', rule },
        { findingId: 'stronger', module: 'billing', rule },
      ],
    });
    expect(
      result.findings.map(({ finding: item, correlation, promoted, matchedArtifactIds }) => [
        item.id,
        item.evidenceLevel,
        correlation,
        promoted,
        matchedArtifactIds,
      ]),
    ).toEqual([
      ['duplicate', 'static_tool', 'conflicting_association', false, []],
      ['capped', 'model_inferred', 'matched', false, ['billing-junit']],
      ['stronger', 'runtime_verified', 'matched', false, ['billing-junit']],
    ]);
  });
});
