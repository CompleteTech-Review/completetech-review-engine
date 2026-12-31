import { describe, expect, it } from 'vitest';
import { projectLicenseControlVersionContinuity } from '../src/license-control-version-continuity.js';
import { mapLicensePolicyControls } from '../src/license-policy-controls.js';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';
import type {
  PolicyControlMappingTable,
  PolicyMappingRevisions,
} from '../src/policy-control-mapping.js';

const revisions: PolicyMappingRevisions = {
  policyBundle: 'license-bundle',
  policyBundleRevision: 'r1',
  standard: 'standard',
  standardRevision: 'r1',
};
const provenance = { origin: 'executed' as const, tool: 'scancode-toolkit', version: '32.2.1' };

function snapshot(
  version: string,
  rows: Array<{
    ruleId: string;
    outcome?: 'matched' | 'unmatched' | 'undefined';
    controlId?: string;
  }> = [],
  opts: { identity?: string; scanVersion?: string; policyRevision?: string } = {},
) {
  const policyRevisions = { ...revisions, policyBundleRevision: opts.policyRevision ?? 'r1' };
  const controls: PolicyControlMappingTable = {
    version: '1.0.0',
    entries: [...new Set(rows.map((row) => row.ruleId))].map((ruleId) => ({
      ...policyRevisions,
      ruleId,
      controlIds: rows
        .filter((row) => row.ruleId === ruleId)
        .map((row) => row.controlId ?? 'LIC-1'),
    })),
  };
  const inventory = reconcileScanCodeLicenseInventory({
    reviewedPackages: [{ name: 'widget', version }],
    scanRows: [],
    knownLicenses: ['MIT'],
    knownExceptions: [],
    provenance: { ...provenance, version: opts.scanVersion ?? provenance.version },
  });
  const policy = mapLicensePolicyControls(
    policyRevisions,
    controls,
    { origin: 'executed', tool: 'opa', version: '0.70.0', independentlyAttributed: true },
    rows.map((row) => ({
      packageName: 'widget',
      packageVersion: version,
      ruleId: row.ruleId,
      outcome: row.outcome ?? 'matched',
    })),
  );
  return {
    scanSnapshotIdentity: opts.identity ?? `scan-${version}`,
    policySnapshotIdentity: opts.identity ?? `scan-${version}`,
    inventory,
    policy,
  };
}

describe('license control version continuity', () => {
  it('reports controls missing on the replacement while preserving retained coverage and both versions', () => {
    const result = projectLicenseControlVersionContinuity({
      old: {
        snapshot: snapshot('1.0.0', [
          { ruleId: 'old-rule', controlId: 'LIC-OLD' },
          { ruleId: 'keep-rule', controlId: 'LIC-KEEP' },
        ]),
        package: { name: 'widget', version: '1.0.0' },
      },
      new: {
        snapshot: snapshot('2.0.0', [{ ruleId: 'keep-rule', controlId: 'LIC-KEEP' }]),
        package: { name: 'widget', version: '2.0.0' },
      },
    });
    expect(result.status).toBe('comparable');
    expect(result.packages).toEqual([
      { old: { name: 'widget', version: '1.0.0' }, new: { name: 'widget', version: '2.0.0' } },
    ]);
    expect(result.missingControls).toEqual([{ controlId: 'LIC-OLD', ruleIds: ['old-rule'] }]);
    expect(result.retainedControlIds).toEqual(['LIC-KEEP']);
  });

  it('separates changed policy revisions from control gaps', () => {
    const result = projectLicenseControlVersionContinuity({
      old: {
        snapshot: snapshot('1.0.0', [{ ruleId: 'old-rule', controlId: 'LIC-1' }]),
        package: { name: 'widget', version: '1.0.0' },
      },
      new: {
        snapshot: snapshot('2.0.0', [{ ruleId: 'new-rule', controlId: 'LIC-2' }], {
          policyRevision: 'r2',
        }),
        package: { name: 'widget', version: '2.0.0' },
      },
    });
    expect(result.policyRevisionChanged).toBe(true);
    expect(result.missingControls).toEqual([]);
    expect(result.revisionComparison).toEqual({ old: expect.any(Object), new: expect.any(Object) });
  });

  it('keeps old-version observations unmatched on the new side and counts duplicates', () => {
    const old = snapshot('1.0.0', [{ ruleId: 'keep', controlId: 'LIC-1' }]);
    const newSnapshot = snapshot('2.0.0');
    const result = projectLicenseControlVersionContinuity({
      old: { snapshot: old, package: { name: 'widget', version: '1.0.0' } },
      new: {
        snapshot: {
          ...newSnapshot,
          policy: mapLicensePolicyControls(
            revisions,
            {
              version: '1.0.0',
              entries: [{ ...revisions, ruleId: 'keep', controlIds: ['LIC-1'] }],
            },
            { origin: 'executed', tool: 'opa', version: '0.70.0', independentlyAttributed: true },
            [1, 2].map(() => ({
              packageName: 'widget',
              packageVersion: '1.0.0',
              ruleId: 'keep',
              outcome: 'matched' as const,
            })),
          ),
        },
        package: { name: 'widget', version: '2.0.0' },
      },
    });
    expect(result.new.unmatchedPolicyOutcomes).toHaveLength(1);
    expect(result.new.unmatchedPolicyOutcomes[0]?.occurrenceCount).toBe(2);
    expect(result.missingControls).toEqual([{ controlId: 'LIC-1', ruleIds: ['keep'] }]);
  });

  it('marks scanner snapshots with different tool versions incomparable and emits no gaps', () => {
    const result = projectLicenseControlVersionContinuity({
      old: {
        snapshot: snapshot('1.0.0', [{ ruleId: 'keep', controlId: 'LIC-1' }]),
        package: { name: 'widget', version: '1.0.0' },
      },
      new: {
        snapshot: snapshot('2.0.0', [], { scanVersion: '33.0.0' }),
        package: { name: 'widget', version: '2.0.0' },
      },
    });
    expect(result.status).toBe('incomparable');
    expect(result.missingControls).toEqual([]);
    expect(result.incomparabilityReasons).toContain('scanner-provenance-changed');
  });

  it('preserves caller-claimed evidence on both sides without promotion', () => {
    const callerClaimed = (version: string) => {
      const base = snapshot(version, [{ ruleId: 'keep', controlId: 'LIC-1' }]);
      const policy = mapLicensePolicyControls(
        revisions,
        { version: '1.0.0', entries: [{ ...revisions, ruleId: 'keep', controlIds: ['LIC-1'] }] },
        { origin: 'caller_claimed', tool: 'opa', version: '0.70.0', independentlyAttributed: true },
        [{ packageName: 'widget', packageVersion: version, ruleId: 'keep', outcome: 'matched' }],
      );
      return {
        ...base,
        inventory: {
          ...base.inventory,
          evidenceLevel: 'model_inferred' as const,
          provenance: {
            origin: 'caller_claimed' as const,
            tool: 'scancode-toolkit',
            version: '32.2.1',
          },
        },
        policy,
      };
    };
    const result = projectLicenseControlVersionContinuity({
      old: { snapshot: callerClaimed('1.0.0'), package: { name: 'widget', version: '1.0.0' } },
      new: { snapshot: callerClaimed('2.0.0'), package: { name: 'widget', version: '2.0.0' } },
    });
    expect(result.old.scan.evidenceLevel).toBe('model_inferred');
    expect(result.new.scan.evidenceLevel).toBe('model_inferred');
    expect(result.old.packages[0]?.policyObservations[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.new.packages[0]?.policyObservations[0]?.evidenceLevel).toBe('model_inferred');
  });
});
