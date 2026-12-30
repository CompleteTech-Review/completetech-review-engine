import { describe, expect, it } from 'vitest';
import {
  LICENSE_POLICY_CONTROLS_VERSION,
  mapLicensePolicyControls,
  type LicensePolicyOutcome,
  type LicensePolicyProvenance,
} from '../src/license-policy-controls.js';
import type {
  PolicyControlMappingTable,
  PolicyMappingRevisions,
} from '../src/policy-control-mapping.js';

const revisions: PolicyMappingRevisions = {
  policyBundle: 'license-policy-bundle',
  policyBundleRevision: '2026.05.1+rev.2',
  standard: 'corp-license-controls',
  standardRevision: '2.1.0',
};

const executedProvenance: LicensePolicyProvenance = {
  origin: 'executed',
  tool: 'opa',
  version: '0.70.0',
  independentlyAttributed: true,
};

const mappings: PolicyControlMappingTable = {
  version: '1.0.0',
  entries: [
    {
      policyBundle: 'license-policy-bundle',
      policyBundleRevision: '2026.05.1+rev.2',
      ruleId: 'license.copyleft_review',
      standard: 'corp-license-controls',
      standardRevision: '2.1.0',
      controlIds: ['LIC-002', 'LIC-001'],
    },
    {
      policyBundle: 'license-policy-bundle',
      policyBundleRevision: '2026.05.1+rev.1',
      ruleId: 'license.copyleft_review',
      standard: 'corp-license-controls',
      standardRevision: '2.1.0',
      controlIds: ['LIC-OLD-BUNDLE'],
    },
    {
      policyBundle: 'license-policy-bundle',
      policyBundleRevision: '2026.05.1+rev.2',
      ruleId: 'license.copyleft_review',
      standard: 'corp-license-controls',
      standardRevision: '1.0.0',
      controlIds: ['LIC-OLD-STD'],
    },
    {
      policyBundle: 'other-license-bundle',
      policyBundleRevision: '2026.05.1+rev.2',
      ruleId: 'license.copyleft_review',
      standard: 'corp-license-controls',
      standardRevision: '2.1.0',
      controlIds: ['LIC-OTHER-BUNDLE'],
    },
    {
      policyBundle: 'license-policy-bundle',
      policyBundleRevision: '2026.05.1+rev.2',
      ruleId: 'license.notice_check',
      standard: 'corp-license-controls',
      standardRevision: '2.1.0',
      controlIds: ['LIC-010'],
    },
  ],
};

const run = (r: unknown, m: unknown, p: unknown, o: unknown) =>
  mapLicensePolicyControls(r as never, m as never, p as never, o as never);

describe('license-policy-controls', () => {
  it('keeps two package versions separate and promotes only independently attributed executed results to static_tool', () => {
    const outcomes: LicensePolicyOutcome[] = [
      {
        packageName: 'example-lib',
        packageVersion: '1.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'matched',
      },
      {
        packageName: 'example-lib',
        packageVersion: '2.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'unmatched',
      },
    ];
    const before = structuredClone({ revisions, mappings, executedProvenance, outcomes });

    const result = mapLicensePolicyControls(revisions, mappings, executedProvenance, outcomes);

    expect(result.mapperVersion).toBe(LICENSE_POLICY_CONTROLS_VERSION);
    expect(result.mappingVersion).toBe('1.0.0');
    expect(result.revisions).toEqual(revisions);
    expect(result.provenance).toEqual(executedProvenance);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidence).toEqual({ source: 'static_tool', tier: 0 });
    expect(result.trustKeeperMappingEvidenceLevel).toBe('model_inferred');
    expect(result.results).toEqual([
      {
        packageName: 'example-lib',
        packageVersion: '1.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'matched',
        status: 'mapped',
        controlIds: ['LIC-001', 'LIC-002'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        packageName: 'example-lib',
        packageVersion: '2.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'unmatched',
        status: 'mapped',
        controlIds: ['LIC-001', 'LIC-002'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect({ revisions, mappings, executedProvenance, outcomes }).toEqual(before);
  });

  it('keeps caller-claimed, model-inferred and unattributed executed output at model_inferred', () => {
    const outcomes: LicensePolicyOutcome[] = [
      {
        packageName: '@scope/pkg',
        packageVersion: '1.2.3+build.4',
        ruleId: 'license.notice_check',
        outcome: 'matched',
      },
    ];

    for (const provenance of [
      { origin: 'caller_claimed', tool: 'opa', version: '0.70.0', independentlyAttributed: false },
      { origin: 'caller_claimed', tool: 'opa', version: '0.70.0', independentlyAttributed: true },
      { origin: 'model_inferred', tool: 'opa', version: '0.70.0', independentlyAttributed: true },
      { origin: 'executed', tool: 'opa', version: '0.70.0', independentlyAttributed: false },
    ] satisfies LicensePolicyProvenance[]) {
      const result = mapLicensePolicyControls(revisions, mappings, provenance, outcomes);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.evidence).toEqual({ source: 'model', tier: 0 });
      expect(result.trustKeeperMappingEvidenceLevel).toBe('model_inferred');
      expect(result.results[0]).toMatchObject({
        status: 'mapped',
        controlIds: ['LIC-010'],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      });
    }
  });

  it('does not match stale bundle or standard revisions and leaves them unmapped', () => {
    const outcomes: LicensePolicyOutcome[] = [
      {
        packageName: 'example-lib',
        packageVersion: '1.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'matched',
      },
    ];

    const staleBundleTable: PolicyControlMappingTable = {
      version: '1.0.0',
      entries: [
        {
          ...revisions,
          policyBundleRevision: '2026.05.1+rev.1',
          ruleId: 'license.copyleft_review',
          controlIds: ['LIC-OLD-BUNDLE'],
        },
      ],
    };
    const staleStandardTable: PolicyControlMappingTable = {
      version: '1.0.0',
      entries: [
        {
          ...revisions,
          standardRevision: '1.0.0',
          ruleId: 'license.copyleft_review',
          controlIds: ['LIC-OLD-STD'],
        },
      ],
    };

    const bundleResult = mapLicensePolicyControls(
      revisions,
      staleBundleTable,
      executedProvenance,
      outcomes,
    );
    expect(bundleResult.results[0]).toMatchObject({
      status: 'unmapped',
      controlIds: [],
      evidenceLevel: 'static_tool',
    });

    const standardResult = mapLicensePolicyControls(
      revisions,
      staleStandardTable,
      executedProvenance,
      outcomes,
    );
    expect(standardResult.results[0]).toMatchObject({
      status: 'unmapped',
      controlIds: [],
      evidenceLevel: 'static_tool',
    });

    const otherBundleResult = mapLicensePolicyControls(
      { ...revisions, policyBundle: 'missing-bundle' },
      mappings,
      executedProvenance,
      outcomes,
    );
    expect(otherBundleResult.results[0]).toMatchObject({
      status: 'unmapped',
      controlIds: [],
    });
  });

  it('preserves conflicting control mappings as ambiguous and never picks a winner', () => {
    const conflicting: PolicyControlMappingTable = {
      version: '1.0.0',
      entries: [
        {
          ...revisions,
          ruleId: 'license.copyleft_review',
          controlIds: ['LIC-001'],
        },
        {
          ...revisions,
          ruleId: 'license.copyleft_review',
          controlIds: ['LIC-002'],
        },
      ],
    };
    const outcomes: LicensePolicyOutcome[] = [
      {
        packageName: 'example-lib',
        packageVersion: '1.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'matched',
      },
    ];

    const forward = mapLicensePolicyControls(revisions, conflicting, executedProvenance, outcomes);
    const reversed = mapLicensePolicyControls(
      revisions,
      { ...conflicting, entries: [...conflicting.entries].reverse() },
      executedProvenance,
      outcomes,
    );

    expect(forward.results[0]).toEqual({
      packageName: 'example-lib',
      packageVersion: '1.0.0',
      ruleId: 'license.copyleft_review',
      outcome: 'matched',
      status: 'ambiguous',
      controlIds: [],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(reversed).toEqual(forward);
  });

  it('treats identical duplicate mappings as mapped regardless of control ID order', () => {
    const identical: PolicyControlMappingTable = {
      version: '1.0.0',
      entries: [
        {
          ...revisions,
          ruleId: 'license.copyleft_review',
          controlIds: ['LIC-002', 'LIC-001'],
        },
        {
          ...revisions,
          ruleId: 'license.copyleft_review',
          controlIds: ['LIC-001', 'LIC-002'],
        },
      ],
    };
    const result = mapLicensePolicyControls(revisions, identical, executedProvenance, [
      {
        packageName: 'example-lib',
        packageVersion: '1.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'matched',
      },
    ]);

    expect(result.results[0]).toMatchObject({
      status: 'mapped',
      controlIds: ['LIC-001', 'LIC-002'],
      evidenceLevel: 'static_tool',
    });
  });

  it('preserves mapped, unmapped (missing rule) and ambiguous outcomes separately', () => {
    const mixedTable: PolicyControlMappingTable = {
      version: '1.0.0',
      entries: [
        {
          ...revisions,
          ruleId: 'license.notice_check',
          controlIds: ['LIC-010'],
        },
        {
          ...revisions,
          ruleId: 'license.conflict_rule',
          controlIds: ['LIC-020'],
        },
        {
          ...revisions,
          ruleId: 'license.conflict_rule',
          controlIds: ['LIC-021'],
        },
      ],
    };
    const outcomes: LicensePolicyOutcome[] = [
      {
        packageName: 'pkg-a',
        packageVersion: '1.0.0',
        ruleId: 'license.missing_rule',
        outcome: 'undefined',
      },
      {
        packageName: 'pkg-a',
        packageVersion: '1.0.0',
        ruleId: 'license.conflict_rule',
        outcome: 'matched',
      },
      {
        packageName: 'pkg-a',
        packageVersion: '1.0.0',
        ruleId: 'license.notice_check',
        outcome: 'unmatched',
      },
    ];

    const result = mapLicensePolicyControls(revisions, mixedTable, executedProvenance, outcomes);
    expect(result.results.map((r) => [r.ruleId, r.status, r.controlIds])).toEqual([
      ['license.conflict_rule', 'ambiguous', []],
      ['license.missing_rule', 'unmapped', []],
      ['license.notice_check', 'mapped', ['LIC-010']],
    ]);
  });

  it('is invariant to permutation of outcomes, mapping entries and control IDs', () => {
    const outcomes: LicensePolicyOutcome[] = [
      {
        packageName: 'pkg-b',
        packageVersion: '2.0.0',
        ruleId: 'license.notice_check',
        outcome: 'matched',
      },
      {
        packageName: 'pkg-a',
        packageVersion: '1.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'matched',
      },
      {
        packageName: 'pkg-a',
        packageVersion: '1.0.0',
        ruleId: 'license.copyleft_review',
        outcome: 'unmatched',
      },
      {
        packageName: 'pkg-a',
        packageVersion: '2.0.0',
        ruleId: 'license.missing_rule',
        outcome: 'undefined',
      },
    ];

    const first = mapLicensePolicyControls(revisions, mappings, executedProvenance, outcomes);
    const permuted = mapLicensePolicyControls(
      revisions,
      {
        version: mappings.version,
        entries: [...mappings.entries]
          .reverse()
          .map((entry) => ({ ...entry, controlIds: [...entry.controlIds].reverse() })),
      },
      executedProvenance,
      [...outcomes].reverse(),
    );

    expect(permuted).toEqual(first);
    expect(first.results).toHaveLength(4);
  });

  it('drops unrecognized metadata and never emits compliance verdicts or approval claims', () => {
    const result = run(
      { ...revisions, extra: 'raw bundle text' },
      {
        version: '1.0.0',
        entries: [{ ...mappings.entries[0], note: 'internal policy note' }],
      },
      { ...executedProvenance, signature: 'unverified-sig' },
      [
        {
          packageName: 'example-lib',
          packageVersion: '1.0.0',
          ruleId: 'license.copyleft_review',
          outcome: 'matched',
          spdxExpression: 'MIT OR GPL-3.0-only',
          approved: true,
          compliant: true,
          verdict: 'pass',
          rawOutput: { secret: 'policy-output' },
          controlIds: ['LIC-SPOOFED'],
          evidenceLevel: 'runtime_verified',
        },
      ],
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('raw bundle text');
    expect(serialized).not.toContain('internal policy note');
    expect(serialized).not.toContain('unverified-sig');
    expect(serialized).not.toContain('MIT OR GPL-3.0-only');
    expect(serialized).not.toContain('policy-output');
    expect(serialized).not.toContain('LIC-SPOOFED');
    expect(serialized).not.toContain('runtime_verified');
    expect(serialized).not.toMatch(/compliant|approved|verdict|passed|failed/i);
    expect(result.trustKeeperMappingEvidenceLevel).toBe('model_inferred');
  });

  it('rejects missing or invalid trusted identifiers, provenance, outcomes and bounds without echoing values', () => {
    const validOutcome: LicensePolicyOutcome = {
      packageName: 'example-lib',
      packageVersion: '1.0.0',
      ruleId: 'license.notice_check',
      outcome: 'matched',
    };

    const invalidCases: unknown[][] = [
      [revisions, mappings, executedProvenance, [{ ...validOutcome, packageName: '' }]],
      [revisions, mappings, executedProvenance, [{ ...validOutcome, packageName: 'bad name' }]],
      [revisions, mappings, executedProvenance, [{ ...validOutcome, packageVersion: '' }]],
      [revisions, mappings, executedProvenance, [{ ...validOutcome, packageVersion: '1.0 bad' }]],
      [revisions, mappings, executedProvenance, [{ ...validOutcome, ruleId: 'secret rule text' }]],
      [revisions, mappings, executedProvenance, [{ ...validOutcome, outcome: 'approved' }]],
      [revisions, mappings, { ...executedProvenance, origin: 'verified' }, [validOutcome]],
      [
        revisions,
        mappings,
        { ...executedProvenance, independentlyAttributed: 'true' },
        [validOutcome],
      ],
      [revisions, mappings, { ...executedProvenance, tool: 'opa bad' }, [validOutcome]],
      [revisions, mappings, { ...executedProvenance, version: '0.70 bad' }, [validOutcome]],
      [revisions, mappings, null, [validOutcome]],
      [revisions, mappings, executedProvenance, new Array(1)],
      [revisions, mappings, executedProvenance, Array(1001).fill(validOutcome)],
    ];

    for (const [r, m, p, o] of invalidCases) {
      expect(() => run(r, m, p, o)).toThrow('invalid normalized input');
    }
  });
});
