import { describe, expect, it } from 'vitest';
import { admitInfraCiSummary } from '../src/infra-ci-summary-admission.js';

const scope = {
  tenantId: 'tenant-1',
  installationId: 7,
  repositoryId: 9,
  headSha: 'a'.repeat(40),
};
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const result = {
  ...scope,
  executionId: 'exec-1',
  tool: 'terraform-plan' as const,
  status: 'changes' as const,
  changedResources: 2,
};
const association = {
  ...scope,
  executionId: 'exec-1',
  findingId: finding.id,
  trusted: true,
  reproduction: {
    ...scope,
    executionId: 'exec-1',
    findingId: finding.id,
    verified: true,
    method: 'test' as const,
  },
};
const input = { scope, finding, complete: true, results: [result], associations: [association] };

describe('offline Infra CI summary admission', () => {
  it('projects allowlisted fields and admits an exactly scoped verified test reproduction', () => {
    const output = admitInfraCiSummary(input);
    expect(output.evidenceLevel).toBe('test_reproduced');
    expect(output.evidenceRefs).toEqual(['exec-1']);
    expect(output.results).toEqual([
      { executionId: 'exec-1', tool: 'terraform-plan', status: 'changes', changedResources: 2 },
    ]);
  });

  it('does not promote an ordinary plan difference or validation error without attestation', () => {
    for (const status of ['changes', 'invalid'] as const) {
      const output = admitInfraCiSummary({
        ...input,
        results: [
          { ...result, tool: status === 'invalid' ? 'opentofu-validate' : result.tool, status },
        ],
        associations: [{ ...association, reproduction: undefined }],
      });
      expect(output.evidenceLevel).toBe('static_tool');
      expect(output.evidenceRefs).toEqual([]);
    }
  });

  it('reports available executions when none reproduces the finding', () => {
    const cases = [
      { results: [result], associations: [] },
      { results: [{ ...result, status: 'no_changes' as const }], associations: [] },
      { results: [result], associations: [{ ...association, findingId: 'other-finding' }] },
    ];
    for (const snapshot of cases) {
      const output = admitInfraCiSummary({ ...input, ...snapshot });
      expect(output.card).toBe('CI evidence is available, but none reproduces this finding.');
      expect(output.summary).toBe(output.card);
      expect(output.evidenceLevel).toBe('static_tool');
    }

    const incomplete = admitInfraCiSummary({ ...input, complete: false, associations: [] });
    expect(incomplete.card).toBe(
      'CI evidence is available, but no result in the available records reproduces this finding. The snapshot is incomplete.',
    );
    expect(incomplete.summary).toBe(incomplete.card);
  });

  it('rejects duplicate execution IDs regardless of result order', () => {
    const conflictingResults = [
      { ...result, status: 'no_changes' as const },
      { ...result, status: 'changes' as const },
    ];
    for (const results of [conflictingResults, [...conflictingResults].reverse()]) {
      expect(() => admitInfraCiSummary({ ...input, results })).toThrow('Invalid Infra CI summary');
    }
  });

  it('rejects mismatched scopes and ignores unrelated execution or finding associations', () => {
    for (const bad of [
      { ...input, results: [{ ...result, headSha: 'b'.repeat(40) }] },
      {
        ...input,
        associations: [
          {
            ...association,
            reproduction: { ...association.reproduction, headSha: 'b'.repeat(40) },
          },
        ],
      },
    ]) {
      expect(() => admitInfraCiSummary(bad)).toThrow('Invalid Infra CI summary');
    }
    for (const unrelated of [
      { ...association, executionId: 'other' },
      { ...association, findingId: 'other' },
    ]) {
      expect(admitInfraCiSummary({ ...input, associations: [unrelated] }).evidenceLevel).toBe(
        'static_tool',
      );
    }
  });

  it('does not leak sensitive markers from unknown result, finding or attestation fields', () => {
    const marker = 'SENSITIVE_RAW_PLAN_MARKER';
    let caught = '';
    try {
      admitInfraCiSummary({
        ...input,
        results: [{ ...result, rawPlan: marker, diagnostics: marker, metadata: { marker } }],
        associations: [
          { ...association, reproduction: { ...association.reproduction, diagnostic: marker } },
        ],
      });
    } catch (error) {
      caught = String(error);
    }
    expect(caught).not.toContain(marker);
  });

  it('reports an empty complete snapshot without promoting evidence', () => {
    const output = admitInfraCiSummary({ ...input, results: [], associations: [] });
    expect(output.evidenceLevel).toBe('static_tool');
    expect(output.card).toMatch(/No CI evidence/);
    expect(output.summary).toBe(output.card);
    expect(output.results).toEqual([]);
  });
});
