import { describe, expect, it } from 'vitest';
import { assessPolicyAuditSnapshot } from '../src/policy-audit-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'one', headSha: scope.headSha, evidenceLevel: 'static_tool' } as const;
const item = {
  ...scope,
  findingId: 'one',
  kind: 'ci-license-report',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'r1',
};
const input = {
  scope,
  findings: [finding],
  evidence: [item],
  complete: true,
  additionalCiEvidenceAvailable: false,
};

describe('PolicyAudit review snapshot', () => {
  it('projects matched evidence for each finding without modifying the input', () => {
    const snapshot = structuredClone(input);
    const result = assessPolicyAuditSnapshot(input);
    expect(result.findings[0]).toMatchObject({
      id: 'one',
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['r1'],
    });
    expect(input).toEqual(snapshot);
    expect(
      assessPolicyAuditSnapshot({ ...input, evidence: [{ ...item, findingId: 'other' }] })
        .findings[0]?.evidenceLevel,
    ).toBe('static_tool');
    expect(
      assessPolicyAuditSnapshot({ ...input, evidence: [{ ...item, outcome: 'passed' }] })
        .findings[0]?.evidenceLevel,
    ).toBe('static_tool');
  });
  it('reports complete absence even with no findings and distinguishes an incomplete snapshot', () => {
    const empty = { ...input, findings: [], evidence: [] };
    expect(assessPolicyAuditSnapshot(empty).summary).toContain('No CI evidence');
    expect(assessPolicyAuditSnapshot({ ...empty, complete: false }).summary).toContain('unknown');
    expect(assessPolicyAuditSnapshot({ ...input, evidence: [] }).findings[0]?.card).toContain(
      'No CI evidence',
    );
  });
  it('rejects mismatched scope, duplicate finding ids and malformed evidence even with no findings', () => {
    expect(() => assessPolicyAuditSnapshot({ ...input, findings: [finding, finding] })).toThrow();
    expect(() =>
      assessPolicyAuditSnapshot({ ...input, findings: [{ ...finding, headSha: 'b'.repeat(40) }] }),
    ).toThrow();
    expect(() =>
      assessPolicyAuditSnapshot({
        ...input,
        findings: [],
        evidence: [{ ...item, repositoryId: 3 }],
      }),
    ).toThrow();
    expect(() =>
      assessPolicyAuditSnapshot({
        ...input,
        findings: [],
        evidence: [{ ...item, source: 'runtime' }],
      }),
    ).toThrow();
  });
});
