import { describe, expect, it } from 'vitest';
import { assessInfraSentryCi } from '../src/infra-sentry-ci.js';
import {
  assessInfraSentryCi as publicAssessment,
  PlatformScoutResponseSchema,
} from '../src/index.js';

const scope = { tenantId: 'tenant-1', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'f1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  findingId: 'f1',
  tool: 'terraform-validate' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'reproduced' as const,
  evidenceRef: 'ref-1',
};
const input = { scope, finding, complete: true, evidence: [evidence] };

describe('InfraSentry CI assessment', () => {
  it('preserves both public exports after merging main', () => {
    expect(publicAssessment(input).evidenceLevel).toBe('test_reproduced');
    expect(PlatformScoutResponseSchema.safeParse({ findings: [] }).success).toBe(true);
  });
  it('rejects padded identifiers in both the request and evidence', () => {
    for (const bad of [
      { ...input, finding: { ...finding, id: 'f1 ' } },
      { ...input, evidence: [{ ...evidence, findingId: 'f1 ' }] },
      { ...input, scope: { ...scope, tenantId: 'tenant-1 ' } },
      { ...input, evidence: [{ ...evidence, tenantId: 'tenant-1 ' }] },
      { ...input, evidence: [{ ...evidence, evidenceRef: 'ref-1 ' }] },
    ]) {
      expect(() => assessInfraSentryCi(bad)).toThrow();
    }
  });
  it('limits nonmatching incomplete snapshot claims to available records in both outputs', () => {
    const result = assessInfraSentryCi({
      ...input,
      complete: false,
      evidence: [{ ...evidence, outcome: 'passed' }],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    for (const text of [result.card, result.summary]) {
      expect(text).toMatch(/available records/i);
      expect(text).toMatch(/incomplete/i);
      expect(text).toMatch(/reproduces this finding/i);
    }
  });
  it('raises only for explicitly correlated reproduced results and preserves stronger levels', () => {
    expect(assessInfraSentryCi(input).evidenceLevel).toBe('test_reproduced');
    expect(
      assessInfraSentryCi({
        ...input,
        evidence: [{ ...evidence, tool: 'opentofu-plan', tier: 2, source: 'runtime' }],
      }).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessInfraSentryCi({ ...input, finding: { ...finding, evidenceLevel: 'runtime_verified' } })
        .evidenceLevel,
    ).toBe('runtime_verified');
    for (const item of [
      { ...evidence, findingId: 'other' },
      { ...evidence, outcome: 'passed' },
      { ...evidence, outcome: 'inconclusive' },
    ]) {
      expect(assessInfraSentryCi({ ...input, evidence: [item] }).evidenceLevel).toBe('static_tool');
    }
  });
  it('reports availability separately from matching, including incomplete snapshots', () => {
    const empty = assessInfraSentryCi({ ...input, evidence: [] });
    expect(empty.card).toMatch(/No CI evidence/);
    expect(empty.summary).toBe(empty.card);
    expect(assessInfraSentryCi({ ...input, complete: false, evidence: [] }).card).toMatch(
      /unknown/i,
    );
    expect(
      assessInfraSentryCi({ ...input, evidence: [{ ...evidence, findingId: 'other' }] }).card,
    ).toMatch(/none reproduces/);
    expect(assessInfraSentryCi({ ...input, complete: false }).card).toMatch(/incomplete/);
  });
  it('rejects wrong tenant, installation, repository, head and invalid tool or tier without mutation', () => {
    for (const change of [
      { tenantId: 'other' },
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tool: 'untrusted' },
      { tier: 0 },
    ]) {
      const bad = { ...input, evidence: [{ ...evidence, ...change }] };
      const before = structuredClone(bad);
      expect(() => assessInfraSentryCi(bad)).toThrow();
      expect(bad).toEqual(before);
    }
    expect(() =>
      assessInfraSentryCi({ ...input, finding: { ...finding, headSha: 'b'.repeat(40) } }),
    ).toThrow();
    expect(() =>
      assessInfraSentryCi({ ...input, scope: { ...scope, headSha: 'b'.repeat(40) } }),
    ).toThrow();
  });
  it('returns only matching references, deduplicated and sorted', () => {
    expect(
      assessInfraSentryCi({
        ...input,
        evidence: [
          evidence,
          { ...evidence, evidenceRef: 'a' },
          evidence,
          { ...evidence, findingId: 'other' },
        ],
      }).evidenceRefs,
    ).toEqual(['a', 'ref-1']);
  });
});
