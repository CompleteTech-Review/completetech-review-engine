import { describe, expect, it } from 'vitest';
import {
  projectLicenseControlCoverage,
  type LicenseControlCoverageInput,
} from '../src/license-control-coverage.js';
import { mapLicensePolicyControls } from '../src/license-policy-controls.js';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';
import type {
  PolicyControlMappingTable,
  PolicyMappingRevisions,
} from '../src/policy-control-mapping.js';

const revisions: PolicyMappingRevisions = {
  policyBundle: 'license-bundle',
  policyBundleRevision: 'r1',
  standard: 'license-standard',
  standardRevision: 'r1',
};
const provenance = {
  origin: 'executed' as const,
  tool: 'opa',
  version: '0.70.0',
  independentlyAttributed: true,
};
const mappings: PolicyControlMappingTable = {
  version: '1.0.0',
  entries: [
    { ...revisions, ruleId: 'license.review', controlIds: ['LIC-1'] },
    { ...revisions, ruleId: 'license.ambiguous', controlIds: ['LIC-2'] },
    { ...revisions, ruleId: 'license.ambiguous', controlIds: ['LIC-3'] },
  ],
};

function project() {
  const inventory = reconcileScanCodeLicenseInventory({
    reviewedPackages: [
      { name: 'widget', version: '1.0.0' },
      { name: 'widget', version: '2.0.0' },
      { name: 'widget', version: '3.0.0' },
      { name: 'gadget', version: '1.0.0' },
    ],
    scanRows: [
      { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'Mystery OR MIT' },
      { name: 'widget', version: '2.0.0', detectedLicenseExpression: 'MIT' },
      { name: 'widget', version: '2.0.0', detectedLicenseExpression: 'Apache-2.0' },
    ],
    knownLicenses: ['MIT', 'Apache-2.0'],
    knownExceptions: [],
    provenance: { origin: 'executed', tool: 'scancode-toolkit', version: '32.2.1' },
  });
  const policy = mapLicensePolicyControls(revisions, mappings, provenance, [
    {
      packageName: 'widget',
      packageVersion: '1.0.0',
      ruleId: 'license.review',
      outcome: 'matched',
    },
    {
      packageName: 'widget',
      packageVersion: '1.0.0',
      ruleId: 'license.review',
      outcome: 'matched',
    },
    {
      packageName: 'widget',
      packageVersion: '2.0.0',
      ruleId: 'license.ambiguous',
      outcome: 'undefined',
    },
    {
      packageName: 'outside',
      packageVersion: '9.0.0',
      ruleId: 'license.unknown',
      outcome: 'unmatched',
    },
  ]);
  return { inventory, policy };
}

describe('license control coverage projection', () => {
  it('joins exact package versions and retains scan state, mapping state, outcome and evidence separately', () => {
    const { inventory, policy } = project();
    const result = projectLicenseControlCoverage({
      scanSnapshotIdentity: 'sha256:inventory-1',
      policySnapshotIdentity: 'sha256:inventory-1',
      inventory,
      policy,
    });

    expect(
      result.packages.map(({ name, version, scanStatus, policyCoverage }) => [
        name,
        version,
        scanStatus,
        policyCoverage,
      ]),
    ).toEqual([
      ['gadget', '1.0.0', 'missing', 'missing'],
      ['widget', '1.0.0', 'unknown', 'observed'],
      ['widget', '2.0.0', 'conflict', 'observed'],
      ['widget', '3.0.0', 'missing', 'missing'],
    ]);
    expect(result.packages[1]).toMatchObject({
      detectedExpressions: ['Mystery OR MIT'],
      normalizedExpression: 'Mystery OR MIT',
      licenseDiagnostics: [{ code: 'unknown-license', identifier: 'Mystery' }],
      policyObservations: [
        { status: 'mapped', outcome: 'matched', evidenceLevel: 'static_tool', occurrenceCount: 2 },
      ],
    });
    expect(result.packages[2]).toMatchObject({
      detectedExpressions: ['Apache-2.0', 'MIT'],
      normalizedExpression: null,
      licenseDiagnostics: [{ code: 'conflicting-expressions', expressions: ['Apache-2.0', 'MIT'] }],
      policyObservations: [{ status: 'ambiguous', outcome: 'undefined', occurrenceCount: 1 }],
    });
    expect(result.unmatchedPolicyOutcomes).toMatchObject([
      { packageName: 'outside', packageVersion: '9.0.0', status: 'unmapped', outcome: 'unmatched' },
    ]);
    expect(result.summary).toEqual({
      reviewedPackageCount: 4,
      packagesMissingPolicyObservations: 2,
      unmatchedPolicyOutcomeCount: 1,
      duplicatePolicyObservationCount: 1,
    });
    expect(JSON.stringify(result)).not.toMatch(/approved|violation|compliant|verdict/i);
  });

  it('rejects stale independently supplied snapshot identities before producing a report', () => {
    const { inventory, policy } = project();
    expect(() =>
      projectLicenseControlCoverage({
        scanSnapshotIdentity: 'sha256:old',
        policySnapshotIdentity: 'sha256:new',
        inventory,
        policy,
      }),
    ).toThrow('invalid license control coverage input');
  });

  it('preserves scan evidence level and provenance in the projection', () => {
    const { inventory, policy } = project();
    const inferredInventory = reconcileScanCodeLicenseInventory({
      reviewedPackages: [{ name: 'widget', version: '1.0.0' }],
      scanRows: [{ name: 'widget', version: '1.0.0', detectedLicenseExpression: 'Mystery OR MIT' }],
      knownLicenses: ['MIT'],
      knownExceptions: [],
      provenance: { origin: 'model_inferred', tool: 'model', version: 'v1' },
    });
    const executed = projectLicenseControlCoverage({
      scanSnapshotIdentity: 'snapshot-1',
      policySnapshotIdentity: 'snapshot-1',
      inventory,
      policy,
    });
    const inferred = projectLicenseControlCoverage({
      scanSnapshotIdentity: 'snapshot-1',
      policySnapshotIdentity: 'snapshot-1',
      inventory: inferredInventory,
      policy,
    });

    expect(executed.scan).toEqual({
      evidenceLevel: 'static_tool',
      provenance: { origin: 'executed', tool: 'scancode-toolkit', version: '32.2.1' },
    });
    expect(inferred.scan).toEqual({
      evidenceLevel: 'model_inferred',
      provenance: { origin: 'model_inferred', tool: 'model', version: 'v1' },
    });
    expect(JSON.stringify(executed)).not.toBe(JSON.stringify(inferred));
  });

  it('uses stable ordering when both source projectors receive permuted inputs', () => {
    const { inventory, policy } = project();
    const first = projectLicenseControlCoverage({
      scanSnapshotIdentity: 'snapshot-1',
      policySnapshotIdentity: 'snapshot-1',
      inventory,
      policy,
    });
    const permutedPolicy = mapLicensePolicyControls(revisions, mappings, provenance, [
      {
        packageName: 'outside',
        packageVersion: '9.0.0',
        ruleId: 'license.unknown',
        outcome: 'unmatched',
      },
      {
        packageName: 'widget',
        packageVersion: '2.0.0',
        ruleId: 'license.ambiguous',
        outcome: 'undefined',
      },
      {
        packageName: 'widget',
        packageVersion: '1.0.0',
        ruleId: 'license.review',
        outcome: 'matched',
      },
      {
        packageName: 'widget',
        packageVersion: '1.0.0',
        ruleId: 'license.review',
        outcome: 'matched',
      },
    ]);
    const second = projectLicenseControlCoverage({
      scanSnapshotIdentity: 'snapshot-1',
      policySnapshotIdentity: 'snapshot-1',
      inventory: {
        ...inventory,
        packages: [...inventory.packages].reverse().map((pkg) => ({
          ...pkg,
          detectedExpressions: [...pkg.detectedExpressions].reverse(),
          diagnostics: pkg.diagnostics.map((diagnostic) =>
            diagnostic.code === 'conflicting-expressions'
              ? { ...diagnostic, expressions: [...diagnostic.expressions].reverse() }
              : diagnostic,
          ),
        })),
      },
      policy: permutedPolicy,
    } as LicenseControlCoverageInput);
    expect(second).toEqual(first);
  });
});
