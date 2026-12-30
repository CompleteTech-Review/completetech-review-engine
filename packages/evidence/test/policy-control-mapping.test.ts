import { describe, expect, it } from 'vitest';
import {
  POLICY_CONTROL_MAPPING_VERSION,
  mapPolicyControlEvidence,
  type PolicyControlMappingTable,
  type PolicyObservation,
  type PolicyMappingRevisions,
} from '../src/policy-control-mapping.js';

const revisions: PolicyMappingRevisions = {
  policyBundle: 'authz-bundle',
  policyBundleRevision: '2026.04.1+rev.2',
  standard: 'owasp-asvs',
  standardRevision: '4.0.3',
};

const mappings: PolicyControlMappingTable = {
  version: '1.0.0',
  entries: [
    {
      policyBundle: 'authz-bundle',
      policyBundleRevision: '2026.04.1+rev.2',
      ruleId: 'authz.deny_missing_tenant',
      standard: 'owasp-asvs',
      standardRevision: '4.0.3',
      controlIds: ['V4.1.1', 'V4.2.1'],
    },
    {
      policyBundle: 'authz-bundle',
      policyBundleRevision: '2026.04.1+rev.1',
      ruleId: 'authz.deny_missing_tenant',
      standard: 'owasp-asvs',
      standardRevision: '4.0.3',
      controlIds: ['V1.1.1'],
    },
    {
      policyBundle: 'authz-bundle',
      policyBundleRevision: '2026.04.1+rev.2',
      ruleId: 'authz.deny_missing_tenant',
      standard: 'owasp-asvs',
      standardRevision: '5.0.0',
      controlIds: ['V9.9.9'],
    },
    {
      policyBundle: 'other-bundle',
      policyBundleRevision: '2026.04.1+rev.2',
      ruleId: 'authz.deny_missing_tenant',
      standard: 'owasp-asvs',
      standardRevision: '4.0.3',
      controlIds: ['V8.8.8'],
    },
    {
      policyBundle: 'authz-bundle',
      policyBundleRevision: '2026.04.1+rev.2',
      ruleId: 'authz.session_timeout',
      standard: 'owasp-asvs',
      standardRevision: '4.0.3',
      controlIds: ['V3.3.1'],
    },
  ],
};

const observation: PolicyObservation = {
  ruleId: 'authz.deny_missing_tenant',
  location: { path: 'src/auth/guard.ts', line: 12, column: 3, endLine: 18, endColumn: 20 },
};

const run = (r: unknown, m: unknown, o: unknown) =>
  mapPolicyControlEvidence(r as never, m as never, o as never);

describe('policy-control-mapping', () => {
  it('maps multiple controls per rule, preserves locations and keeps conclusions model_inferred', () => {
    const observations: PolicyObservation[] = [
      observation,
      {
        ruleId: 'authz.session_timeout',
        location: { path: 'src/auth/session.ts', line: 5 },
      },
      {
        ruleId: 'authz.file_level',
        location: { path: 'policies/authz.rego' },
      },
    ];
    const before = structuredClone({ revisions, mappings, observations });

    const result = mapPolicyControlEvidence(revisions, mappings, observations);

    expect(result.mapperVersion).toBe(POLICY_CONTROL_MAPPING_VERSION);
    expect(result.mappingVersion).toBe('1.0.0');
    expect(result.revisions).toEqual(revisions);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidence).toEqual({ source: 'model', tier: 0 });
    expect(result.results).toEqual([
      {
        ruleId: 'authz.deny_missing_tenant',
        location: observation.location,
        status: 'mapped',
        controlIds: ['V4.1.1', 'V4.2.1'],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      },
      {
        ruleId: 'authz.file_level',
        location: { path: 'policies/authz.rego' },
        status: 'unmapped',
        controlIds: [],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      },
      {
        ruleId: 'authz.session_timeout',
        location: { path: 'src/auth/session.ts', line: 5 },
        status: 'mapped',
        controlIds: ['V3.3.1'],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      },
    ]);
    expect({ revisions, mappings, observations }).toEqual(before);
  });

  it('distinguishes reused rule IDs across policy bundle revisions, standard revisions and bundles', () => {
    const oldBundle = mapPolicyControlEvidence(
      { ...revisions, policyBundleRevision: '2026.04.1+rev.1' },
      mappings,
      [observation],
    );
    expect(oldBundle.results[0]).toMatchObject({
      status: 'mapped',
      controlIds: ['V1.1.1'],
      evidenceLevel: 'model_inferred',
    });

    const newStandard = mapPolicyControlEvidence(
      { ...revisions, standardRevision: '5.0.0' },
      mappings,
      [observation],
    );
    expect(newStandard.results[0]).toMatchObject({
      status: 'mapped',
      controlIds: ['V9.9.9'],
    });

    const otherBundle = mapPolicyControlEvidence(
      { ...revisions, policyBundle: 'other-bundle' },
      mappings,
      [observation],
    );
    expect(otherBundle.results[0]).toMatchObject({
      status: 'mapped',
      controlIds: ['V8.8.8'],
    });

    const unknownRevision = mapPolicyControlEvidence(
      { ...revisions, policyBundleRevision: '2026.04.1+rev.999' },
      mappings,
      [observation],
    );
    expect(unknownRevision.results[0]).toMatchObject({
      status: 'unmapped',
      controlIds: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('represents unmapped observations honestly without fabricating controls or verdicts', () => {
    const result = mapPolicyControlEvidence(revisions, { version: '1.0.0', entries: [] }, [
      observation,
    ]);
    expect(result.results).toEqual([
      {
        ruleId: 'authz.deny_missing_tenant',
        location: observation.location,
        status: 'unmapped',
        controlIds: [],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/compliant|verdict|passed|failed|executed/i);
  });

  it('represents conflicting duplicate mappings as ambiguous and never picks a winner', () => {
    const conflicting: PolicyControlMappingTable = {
      version: '1.0.0',
      entries: [
        {
          ...revisions,
          ruleId: 'authz.deny_missing_tenant',
          controlIds: ['V4.1.1'],
        },
        {
          ...revisions,
          ruleId: 'authz.deny_missing_tenant',
          controlIds: ['V4.2.1'],
        },
      ],
    };

    const forward = mapPolicyControlEvidence(revisions, conflicting, [observation]);
    const reversed = mapPolicyControlEvidence(
      revisions,
      { ...conflicting, entries: [...conflicting.entries].reverse() },
      [observation],
    );

    expect(forward.results[0]).toEqual({
      ruleId: 'authz.deny_missing_tenant',
      location: observation.location,
      status: 'ambiguous',
      controlIds: [],
      evidenceLevel: 'model_inferred',
      evidence: { source: 'model', tier: 0 },
    });
    expect(reversed).toEqual(forward);
  });

  it('treats identical duplicate mappings as mapped regardless of control ordering', () => {
    const identical: PolicyControlMappingTable = {
      version: '1.0.0',
      entries: [
        {
          ...revisions,
          ruleId: 'authz.deny_missing_tenant',
          controlIds: ['V4.2.1', 'V4.1.1'],
        },
        {
          ...revisions,
          ruleId: 'authz.deny_missing_tenant',
          controlIds: ['V4.1.1', 'V4.2.1'],
        },
      ],
    };

    const result = mapPolicyControlEvidence(revisions, identical, [observation]);
    expect(result.results[0]).toMatchObject({
      status: 'mapped',
      controlIds: ['V4.1.1', 'V4.2.1'],
      evidenceLevel: 'model_inferred',
    });
  });

  it('is invariant to permutation of observations, mappings and control IDs', () => {
    const obsA: PolicyObservation = {
      ruleId: 'authz.session_timeout',
      location: { path: 'src/b.ts', line: 10 },
    };
    const obsB: PolicyObservation = {
      ruleId: 'authz.deny_missing_tenant',
      location: { path: 'src/a.ts', line: 2, column: 4 },
    };
    const obsC: PolicyObservation = {
      ruleId: 'authz.unmapped',
      location: { path: 'src/a.ts', line: 2 },
    };

    const first = mapPolicyControlEvidence(revisions, mappings, [obsA, obsB, obsC, obsB]);
    const permuted = mapPolicyControlEvidence(
      revisions,
      {
        version: mappings.version,
        entries: [...mappings.entries]
          .reverse()
          .map((entry) => ({ ...entry, controlIds: [...entry.controlIds].reverse() })),
      },
      [obsC, obsB, obsA, obsB],
    );

    expect(permuted).toEqual(first);
    expect(first.results).toHaveLength(4);
  });

  it('returns only bounded identifiers and drops raw evaluated text or extra metadata', () => {
    const result = run(
      { ...revisions, extra: 'raw secret policy source' },
      {
        version: '1.0.0',
        entries: [
          {
            ...mappings.entries[0],
            description: 'raw control text',
          },
        ],
      },
      [
        {
          ...observation,
          message: 'user alice@example.com denied',
          rawInput: { token: 'secret-token' },
          evaluatedText: 'allow = false',
          evidenceLevel: 'static_tool',
          compliant: true,
          location: { ...observation.location, snippet: 'raw code line' },
        },
      ],
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('raw secret policy source');
    expect(serialized).not.toContain('raw control text');
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('allow = false');
    expect(serialized).not.toContain('raw code line');
    expect(serialized).not.toContain('static_tool');
    expect(serialized).not.toContain('compliant');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.results[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('preserves valid repository-relative paths and rejects unsafe or malformed inputs', () => {
    const valid = mapPolicyControlEvidence(revisions, mappings, [
      {
        ruleId: 'authz.session_timeout',
        location: { path: './apps/web/[tenantId]/page.tsx', line: 1 },
      },
    ]);
    expect(valid.results[0]?.location.path).toBe('apps/web/[tenantId]/page.tsx');

    for (const badLocation of [
      { path: '../secret.ts', line: 1 },
      { path: '/etc/passwd', line: 1 },
      { path: 'src/a\\b.ts', line: 1 },
      { path: 'src/a\nfile.ts', line: 1 },
      { path: 'a'.repeat(513), line: 1 },
      { path: 'src/a.ts', line: 0 },
      { path: 'src/a.ts', column: 2 },
      { path: 'src/a.ts', line: 5, endLine: 4 },
      { path: 'src/a.ts', line: 5, column: 6, endLine: 5, endColumn: 3 },
      { path: 'src/a.ts', line: 5, endColumn: 3 },
    ]) {
      expect(() =>
        run(revisions, mappings, [{ ruleId: 'authz.session_timeout', location: badLocation }]),
      ).toThrow('invalid normalized input');
    }

    // Raw text / whitespace rejected in identifiers without echoing.
    expect(() =>
      run(revisions, mappings, [{ ...observation, ruleId: 'secret raw message' }]),
    ).toThrow('invalid normalized input');
    expect(() => run({ ...revisions, policyBundle: 'bad bundle' }, mappings, [])).toThrow(
      'invalid normalized input',
    );
    expect(() => run({ ...revisions, standardRevision: 'a'.repeat(129) }, mappings, [])).toThrow(
      'invalid normalized input',
    );

    // Sparse arrays and oversized inputs rejected.
    expect(() => run(revisions, mappings, new Array(1))).toThrow('invalid normalized input');
    expect(() => run(revisions, mappings, Array(1001).fill(observation))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run(revisions, { version: '1.0.0', entries: Array(1001).fill(mappings.entries[0]) }, []),
    ).toThrow('invalid normalized input');

    // Empty control list and duplicate control IDs inside one mapping rejected.
    expect(() =>
      run(
        revisions,
        {
          version: '1.0.0',
          entries: [{ ...revisions, ruleId: 'r1', controlIds: [] }],
        },
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(
        revisions,
        {
          version: '1.0.0',
          entries: [{ ...revisions, ruleId: 'r1', controlIds: ['V1.1.1', 'V1.1.1'] }],
        },
        [],
      ),
    ).toThrow('invalid normalized input');
  });
});
