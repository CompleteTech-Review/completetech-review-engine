import { describe, expect, it } from 'vitest';
import {
  REGO_DECISION_OBSERVATIONS_VERSION,
  bridgeRegoDecisionObservations,
  type RegoRuleDecision,
  type RegoRuleInventory,
} from '../src/rego-decision-observations.js';
import {
  POLICY_CONTROL_MAPPING_VERSION,
  type PolicyControlMappingTable,
  type PolicyMappingRevisions,
} from '../src/policy-control-mapping.js';

const revisions: PolicyMappingRevisions = {
  policyBundle: 'trustkeeper-authz',
  policyBundleRevision: '2026.12.1+build.4',
  standard: 'owasp-asvs',
  standardRevision: '4.0.3',
};

const inventory: RegoRuleInventory = {
  policyBundle: 'trustkeeper-authz',
  policyBundleRevision: '2026.12.1+build.4',
  ruleIds: [
    'authz.missing_tenant_scope',
    'authz.session_timeout',
    'authz.unmapped_rule',
    'authz.clear_rule',
    'authz.undefined_rule',
    'authz.failed_rule',
    'authz.missing_rule',
  ],
};

const mappings: PolicyControlMappingTable = {
  version: '1.0.0',
  entries: [
    {
      policyBundle: 'trustkeeper-authz',
      policyBundleRevision: '2026.12.1+build.4',
      ruleId: 'authz.missing_tenant_scope',
      standard: 'owasp-asvs',
      standardRevision: '4.0.3',
      controlIds: ['V4.2.1', 'V4.1.1'],
    },
    {
      policyBundle: 'trustkeeper-authz',
      policyBundleRevision: '2026.12.1+build.4',
      ruleId: 'authz.session_timeout',
      standard: 'owasp-asvs',
      standardRevision: '4.0.3',
      controlIds: ['V3.3.1'],
    },
    {
      policyBundle: 'trustkeeper-authz',
      policyBundleRevision: '2026.12.1+build.3',
      ruleId: 'authz.missing_tenant_scope',
      standard: 'owasp-asvs',
      standardRevision: '4.0.3',
      controlIds: ['V1.1.1'],
    },
    {
      policyBundle: 'trustkeeper-authz',
      policyBundleRevision: '2026.12.1+build.4',
      ruleId: 'authz.missing_tenant_scope',
      standard: 'owasp-asvs',
      standardRevision: '5.0.0',
      controlIds: ['V9.9.9'],
    },
  ],
};

const run = (r: unknown, m: unknown, i: unknown, d: unknown) =>
  bridgeRegoDecisionObservations(r as never, m as never, i as never, d as never);

describe('rego-decision-observations', () => {
  it('distinguishes mixed decisions, feeds only attributable violations to mapPolicyControlEvidence and keeps model_inferred ceiling', () => {
    const decisions: RegoRuleDecision[] = [
      {
        ruleId: 'authz.missing_tenant_scope',
        outcome: 'violation',
        location: { path: './src/auth/guard.ts', line: 12, column: 3, endLine: 18, endColumn: 20 },
      },
      {
        ruleId: 'authz.session_timeout',
        outcome: 'violation',
        location: { path: 'src/auth/session.ts', line: 7 },
      },
      {
        ruleId: 'authz.unmapped_rule',
        outcome: 'violation',
        location: { path: 'src/auth/extra.ts', line: 21 },
      },
      { ruleId: 'authz.clear_rule', outcome: 'clear' },
      { ruleId: 'authz.undefined_rule', outcome: 'undefined' },
      { ruleId: 'authz.failed_rule', outcome: 'failed' },
      {
        ruleId: 'authz.not_in_inventory',
        outcome: 'violation',
        location: { path: 'src/x.ts', line: 1 },
      },
    ];
    const before = structuredClone({ revisions, mappings, inventory, decisions });

    const result = bridgeRegoDecisionObservations(revisions, mappings, inventory, decisions);

    expect(result.mapperVersion).toBe(REGO_DECISION_OBSERVATIONS_VERSION);
    expect(result.policyMapperVersion).toBe(POLICY_CONTROL_MAPPING_VERSION);
    expect(result.mappingVersion).toBe('1.0.0');
    expect(result.revisions).toEqual(revisions);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidence).toEqual({ source: 'model', tier: 0 });

    expect(result.mappedViolations).toEqual([
      {
        ruleId: 'authz.missing_tenant_scope',
        location: { path: 'src/auth/guard.ts', line: 12, column: 3, endLine: 18, endColumn: 20 },
        status: 'mapped',
        controlIds: ['V4.1.1', 'V4.2.1'],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      },
      {
        ruleId: 'authz.session_timeout',
        location: { path: 'src/auth/session.ts', line: 7 },
        status: 'mapped',
        controlIds: ['V3.3.1'],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      },
      {
        ruleId: 'authz.unmapped_rule',
        location: { path: 'src/auth/extra.ts', line: 21 },
        status: 'unmapped',
        controlIds: [],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      },
    ]);

    expect(result.coverage).toEqual([
      { ruleId: 'authz.clear_rule', status: 'clear' },
      { ruleId: 'authz.failed_rule', status: 'failed' },
      { ruleId: 'authz.missing_rule', status: 'missing' },
      { ruleId: 'authz.missing_tenant_scope', status: 'violation' },
      { ruleId: 'authz.session_timeout', status: 'violation' },
      { ruleId: 'authz.undefined_rule', status: 'undefined' },
      { ruleId: 'authz.unmapped_rule', status: 'violation' },
    ]);

    expect(result.unavailableCoverage).toEqual([
      { ruleId: 'authz.failed_rule', status: 'failed' },
      { ruleId: 'authz.missing_rule', status: 'missing' },
      { ruleId: 'authz.undefined_rule', status: 'undefined' },
    ]);

    expect(result.unexpectedRuleIds).toEqual(['authz.not_in_inventory']);
    expect({ revisions, mappings, inventory, decisions }).toEqual(before);
  });

  it('retains model_inferred ceiling even when every violation maps unambiguously', () => {
    const smallInventory: RegoRuleInventory = {
      policyBundle: revisions.policyBundle,
      policyBundleRevision: revisions.policyBundleRevision,
      ruleIds: ['authz.session_timeout'],
    };
    const result = bridgeRegoDecisionObservations(revisions, mappings, smallInventory, [
      {
        ruleId: 'authz.session_timeout',
        outcome: 'violation',
        location: { path: 'src/auth/session.ts', line: 10 },
      },
    ]);

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidence).toEqual({ source: 'model', tier: 0 });
    expect(result.unavailableCoverage).toEqual([]);
    expect(result.mappedViolations).toHaveLength(1);
    expect(result.mappedViolations[0]).toMatchObject({
      status: 'mapped',
      controlIds: ['V3.3.1'],
      evidenceLevel: 'model_inferred',
      evidence: { source: 'model', tier: 0 },
    });
    expect(JSON.stringify(result)).not.toMatch(/static_tool|compliant|verdict|passed/i);
  });

  it('handles conflicting duplicate decisions without picking a winner and excludes them from mapping', () => {
    const pairInventory: RegoRuleInventory = {
      policyBundle: revisions.policyBundle,
      policyBundleRevision: revisions.policyBundleRevision,
      ruleIds: ['authz.missing_tenant_scope', 'authz.session_timeout'],
    };
    const decisions: RegoRuleDecision[] = [
      {
        ruleId: 'authz.missing_tenant_scope',
        outcome: 'violation',
        location: { path: 'src/auth/guard.ts', line: 4 },
      },
      { ruleId: 'authz.missing_tenant_scope', outcome: 'clear' },
      {
        ruleId: 'authz.session_timeout',
        outcome: 'violation',
        location: { path: 'src/auth/session.ts', line: 2 },
      },
      {
        ruleId: 'authz.session_timeout',
        outcome: 'violation',
        location: { path: 'src/auth/session.ts', line: 9 },
      },
    ];

    const forward = bridgeRegoDecisionObservations(revisions, mappings, pairInventory, decisions);
    const reversed = bridgeRegoDecisionObservations(
      revisions,
      mappings,
      pairInventory,
      [...decisions].reverse(),
    );

    expect(forward).toEqual(reversed);
    expect(forward.coverage).toEqual([
      { ruleId: 'authz.missing_tenant_scope', status: 'conflicting' },
      { ruleId: 'authz.session_timeout', status: 'violation' },
    ]);
    expect(forward.unavailableCoverage).toEqual([
      { ruleId: 'authz.missing_tenant_scope', status: 'conflicting' },
    ]);
    expect(forward.mappedViolations.map((entry) => entry.ruleId)).toEqual([
      'authz.session_timeout',
      'authz.session_timeout',
    ]);
  });

  it('excludes unattributed violations from mapping and preserves them in unavailableCoverage', () => {
    const singleInventory: RegoRuleInventory = {
      policyBundle: revisions.policyBundle,
      policyBundleRevision: revisions.policyBundleRevision,
      ruleIds: ['authz.missing_tenant_scope'],
    };
    const result = bridgeRegoDecisionObservations(revisions, mappings, singleInventory, [
      {
        ruleId: 'authz.missing_tenant_scope',
        outcome: 'violation',
        attributed: false,
        location: { path: 'src/auth/guard.ts', line: 12 },
      },
    ]);

    expect(result.mappedViolations).toEqual([]);
    expect(result.coverage).toEqual([
      { ruleId: 'authz.missing_tenant_scope', status: 'unattributable' },
    ]);
    expect(result.unavailableCoverage).toEqual([
      { ruleId: 'authz.missing_tenant_scope', status: 'unattributable' },
    ]);
  });

  it('does not alias mappings across mismatched bundle revisions or standard revisions', () => {
    const singleInventory: RegoRuleInventory = {
      policyBundle: revisions.policyBundle,
      policyBundleRevision: '2026.12.1+build.99',
      ruleIds: ['authz.missing_tenant_scope'],
    };
    const wrongBundleRevision = bridgeRegoDecisionObservations(
      { ...revisions, policyBundleRevision: '2026.12.1+build.99' },
      mappings,
      singleInventory,
      [
        {
          ruleId: 'authz.missing_tenant_scope',
          outcome: 'violation',
          location: { path: 'src/auth/guard.ts', line: 12 },
        },
      ],
    );
    expect(wrongBundleRevision.mappedViolations[0]).toMatchObject({
      status: 'unmapped',
      controlIds: [],
      evidenceLevel: 'model_inferred',
    });

    const wrongStandardRevision = bridgeRegoDecisionObservations(
      { ...revisions, standardRevision: '9.9.9' },
      mappings,
      inventory,
      [
        {
          ruleId: 'authz.missing_tenant_scope',
          outcome: 'violation',
          location: { path: 'src/auth/guard.ts', line: 12 },
        },
      ],
    );
    expect(wrongStandardRevision.mappedViolations[0]).toMatchObject({
      status: 'unmapped',
      controlIds: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('drops extra policy inputs and metadata without leaking them into results', () => {
    const singleInventory: RegoRuleInventory = {
      policyBundle: revisions.policyBundle,
      policyBundleRevision: revisions.policyBundleRevision,
      ruleIds: ['authz.session_timeout', 'authz.failed_rule'],
    };
    const result = run(
      { ...revisions, secretBundleNote: 'bundle-secret-value' },
      mappings,
      { ...singleInventory, source: 'package authz\ndeny[msg] { true }' },
      [
        {
          ruleId: 'authz.session_timeout',
          outcome: 'violation',
          location: { path: 'src/auth/session.ts', line: 3, snippet: 'raw-code-snippet' },
          input: { token: 'super-secret-token', email: 'alice@example.com' },
          message: 'raw policy deny message',
          evidenceLevel: 'static_tool',
          verdict: 'non_compliant',
        },
        {
          ruleId: 'authz.failed_rule',
          outcome: 'failed',
          error: 'stack trace with /private/path',
          rawInput: { apiKey: 'raw-api-key' },
        },
      ],
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('bundle-secret-value');
    expect(serialized).not.toContain('package authz');
    expect(serialized).not.toContain('raw-code-snippet');
    expect(serialized).not.toContain('super-secret-token');
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('raw policy deny message');
    expect(serialized).not.toContain('static_tool');
    expect(serialized).not.toContain('non_compliant');
    expect(serialized).not.toContain('/private/path');
    expect(serialized).not.toContain('raw-api-key');
  });

  it('rejects mismatched inventory or decision revisions, incomplete violations and malformed inputs without echoing values', () => {
    // Mismatched inventory bundle/revision.
    expect(() =>
      run(revisions, mappings, { ...inventory, policyBundleRevision: '2026.12.1+build.3' }, []),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(revisions, mappings, { ...inventory, policyBundle: 'other-bundle' }, []),
    ).toThrow('invalid normalized input');

    // Mismatched decision bundle/revision.
    expect(() =>
      run(revisions, mappings, inventory, [
        {
          ruleId: 'authz.clear_rule',
          outcome: 'clear',
          policyBundleRevision: 'other-rev',
        },
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(revisions, mappings, inventory, [
        {
          ruleId: 'authz.clear_rule',
          outcome: 'clear',
          policyBundle: 'other-bundle',
        },
      ]),
    ).toThrow('invalid normalized input');

    // Incomplete violation missing exact source location.
    expect(() =>
      run(revisions, mappings, inventory, [
        {
          ruleId: 'authz.missing_tenant_scope',
          outcome: 'violation',
        },
      ]),
    ).toThrow('invalid normalized input');

    // A file-only location cannot support an exact source finding.
    expect(() =>
      run(revisions, mappings, inventory, [
        {
          ruleId: 'authz.missing_tenant_scope',
          outcome: 'violation',
          location: { path: 'src/auth/guard.ts' },
        },
      ]),
    ).toThrow('invalid normalized input');

    // Unsafe location path.
    expect(() =>
      run(revisions, mappings, inventory, [
        {
          ruleId: 'authz.missing_tenant_scope',
          outcome: 'violation',
          location: { path: '../secret.ts', line: 1 },
        },
      ]),
    ).toThrow('invalid normalized input');

    // Duplicate rule IDs in inventory.
    expect(() =>
      run(
        revisions,
        mappings,
        { ...inventory, ruleIds: ['authz.clear_rule', 'authz.clear_rule'] },
        [],
      ),
    ).toThrow('invalid normalized input');

    // Sparse arrays, unknown outcome, invalid identifiers, oversized inputs.
    expect(() => run(revisions, mappings, inventory, new Array(1))).toThrow(
      'invalid normalized input',
    );
    expect(() => run(revisions, mappings, { ...inventory, ruleIds: new Array(1) }, [])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run(revisions, mappings, inventory, [{ ruleId: 'authz.clear_rule', outcome: 'passed' }]),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(revisions, mappings, inventory, [{ ruleId: 'secret policy input', outcome: 'clear' }]),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(
        revisions,
        mappings,
        {
          ...inventory,
          ruleIds: Array.from({ length: 1001 }, (_, i) => `rule.${i}`),
        },
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(
        revisions,
        mappings,
        inventory,
        Array.from({ length: 1001 }, () => ({ ruleId: 'authz.clear_rule', outcome: 'clear' })),
      ),
    ).toThrow('invalid normalized input');
  });
});
