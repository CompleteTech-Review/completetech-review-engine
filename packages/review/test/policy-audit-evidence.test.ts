import { describe, expect, it } from 'vitest';
import { assessPolicyAuditEvidence } from '../src/policy-audit-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'model_inferred' };
const item = {
  ...scope,
  findingId: finding.id,
  kind: 'ci-sbom-report',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'report-1',
};
const assess = (evidence: unknown[], complete = true) =>
  assessPolicyAuditEvidence({ scope, finding, evidence, complete });

describe('PolicyAudit CI evidence', () => {
  it('accepts both report kinds and promotes only matching reproduced results', () => {
    for (const kind of ['ci-sbom-report', 'ci-license-report']) {
      expect(assess([{ ...item, kind }])).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1'],
      });
      expect(
        assess([{ ...item, kind, tier: 2, source: 'runtime', evidenceLevel: 'runtime_verified' }])
          .evidenceLevel,
      ).toBe('runtime_verified');
    }
    for (const change of [
      { findingId: 'other' },
      { outcome: 'passed' },
      { outcome: 'inconclusive' },
    ])
      expect(assess([{ ...item, ...change }])).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    expect(
      assess([
        item,
        item,
        { ...item, source: 'runtime', evidenceLevel: 'runtime_verified', evidenceRef: 'report-2' },
      ]),
    ).toMatchObject({ evidenceLevel: 'runtime_verified', evidenceRefs: ['report-1', 'report-2'] });
  });
  it('rejects mixed scopes, invalid levels and malformed records', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { kind: 'other' },
      { source: 'test', evidenceLevel: 'runtime_verified' },
      { source: 'static_tool', evidenceLevel: 'test_reproduced' },
      { evidenceRef: ' ' },
    ])
      expect(() => assess([{ ...item, ...change }])).toThrow();
    expect(() =>
      assessPolicyAuditEvidence({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        evidence: [],
        complete: true,
      }),
    ).toThrow();
    expect(() =>
      assessPolicyAuditEvidence({
        scope,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
        evidence: [],
        complete: true,
      }),
    ).toThrow();
  });
  it('reports absence, uncertainty, and unrelated evidence in both outputs', () => {
    for (const [items, complete, text] of [
      [[], true, 'No CI evidence'],
      [[], false, 'unknown'],
      [[{ ...item, findingId: 'other' }], true, 'none reproduces'],
      [[item], true, 'Matching CI evidence'],
    ] as const) {
      const result = assess([...items], complete);
      expect(result.card).toContain(text);
      expect(result.summary).toContain(text);
      if (!complete) expect(result.card).toContain('incomplete');
    }
    expect(
      assessPolicyAuditEvidence({
        scope,
        finding: { ...finding, evidenceLevel: 'static_tool' },
        evidence: [],
        complete: true,
      }).evidenceLevel,
    ).toBe('static_tool');
  });
});
