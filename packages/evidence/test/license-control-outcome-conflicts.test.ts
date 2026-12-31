import { describe, expect, it } from 'vitest';
import { analyzeLicenseControlOutcomeConflicts } from '../src/license-control-outcome-conflicts.js';
import { projectLicenseControlCoverage } from '../src/license-control-coverage.js';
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
const mappings: PolicyControlMappingTable = {
  version: '1.0.0',
  entries: [
    { ...revisions, ruleId: 'rule.one', controlIds: ['LIC-1'] },
    { ...revisions, ruleId: 'rule.two', controlIds: ['LIC-1'] },
  ],
};

function report(
  outcomes: Array<{
    packageName: string;
    packageVersion: string;
    ruleId: string;
    outcome: 'matched' | 'unmatched' | 'undefined';
  }>,
  origin: 'executed' | 'caller_claimed' = 'executed',
) {
  const provenance = {
    origin,
    tool: 'opa',
    version: '0.70.0',
    independentlyAttributed: origin === 'executed',
  } as const;
  const policy = mapLicensePolicyControls(revisions, mappings, provenance, outcomes);
  const inventory = reconcileScanCodeLicenseInventory({
    reviewedPackages: [
      ...new Map(
        outcomes.map((value) => [
          `${value.packageName}@${value.packageVersion}`,
          { name: value.packageName, version: value.packageVersion },
        ]),
      ).values(),
    ],
    scanRows: [],
    knownLicenses: [],
    knownExceptions: [],
    provenance: { origin: 'executed', tool: 'scancode-toolkit', version: '32.2.1' },
  });
  const coverage = projectLicenseControlCoverage({
    scanSnapshotIdentity: 'snapshot-1',
    policySnapshotIdentity: 'snapshot-1',
    inventory,
    policy,
  });
  return analyzeLicenseControlOutcomeConflicts(coverage, policy);
}

const outcome = (
  packageVersion: string,
  ruleId: string,
  value: 'matched' | 'unmatched' | 'undefined' = 'matched',
) => ({
  packageName: 'widget',
  packageVersion,
  ruleId,
  outcome: value,
});

describe('license control outcome conflicts', () => {
  it('reports contradictions with repeated occurrence counts and unknowns', () => {
    const result = report([
      outcome('1.0.0', 'rule.one', 'matched'),
      outcome('1.0.0', 'rule.one', 'matched'),
      outcome('1.0.0', 'rule.one', 'unmatched'),
      outcome('1.0.0', 'rule.one', 'undefined'),
    ]);
    expect(result.conflicts).toEqual([
      {
        packageName: 'widget',
        packageVersion: '1.0.0',
        controlId: 'LIC-1',
        ruleId: 'rule.one',
        revisions,
        matchedCount: 2,
        unmatchedCount: 1,
        unknownCount: 1,
      },
    ]);
  });

  it('keeps consistent repeats, rules, package versions and unmapped rules separate', () => {
    const result = report([
      outcome('1.0.0', 'rule.one'),
      outcome('1.0.0', 'rule.one'),
      outcome('1.0.0', 'rule.two', 'unmatched'),
      outcome('2.0.0', 'rule.one', 'unmatched'),
      outcome('1.0.0', 'rule.missing', 'matched'),
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.unmappedOutcomes).toEqual([
      {
        packageName: 'widget',
        packageVersion: '1.0.0',
        ruleId: 'rule.missing',
        outcome: 'matched',
        occurrenceCount: 1,
      },
    ]);
  });

  it('is deterministic under reordered observations and preserves independent provenance ceilings', () => {
    const values = [
      outcome('1.0.0', 'rule.one', 'matched'),
      outcome('1.0.0', 'rule.one', 'unmatched'),
    ];
    const first = report(values, 'caller_claimed');
    const second = report([...values].reverse(), 'caller_claimed');
    expect(second).toEqual(first);
    expect(first.scan).toMatchObject({
      evidenceLevel: 'static_tool',
      provenance: { origin: 'executed' },
    });
    expect(first.policy).toMatchObject({
      provenance: { origin: 'caller_claimed', independentlyAttributed: false },
      evidenceLevel: 'model_inferred',
    });
  });
});
