import { describe, expect, it } from 'vitest';
import { assessDataGuardEvidence } from '../src/data-guard-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  findingId: finding.id,
  tool: 'pgtap' as const,
  tier: 1 as const,
  outcome: 'reproduced' as const,
  evidenceLevel: 'test_reproduced' as const,
  evidenceRef: 'artifact-1',
};

describe('DataGuard CI evidence assessment', () => {
  it('raises only the matching finding and preserves evidence references', () => {
    expect(
      assessDataGuardEvidence({ scope, finding, complete: true, evidence: [evidence] }),
    ).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['artifact-1'],
    });
    expect(
      assessDataGuardEvidence({
        scope,
        finding,
        complete: true,
        evidence: [{ ...evidence, findingId: 'other' }],
      }).evidenceLevel,
    ).toBe('static_tool');
  });
  it('supports verified runtime evidence and ignores a passing or inconclusive result', () => {
    const runtime = {
      ...evidence,
      tool: 'explain' as const,
      tier: 2 as const,
      evidenceLevel: 'runtime_verified' as const,
    };
    expect(
      assessDataGuardEvidence({ scope, finding, complete: true, evidence: [runtime] })
        .evidenceLevel,
    ).toBe('runtime_verified');
    for (const outcome of ['passed', 'inconclusive'] as const) {
      expect(
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...runtime, outcome }],
        }).evidenceLevel,
      ).toBe('static_tool');
    }
  });
  it('distinguishes an empty complete snapshot from an incomplete one in card and summary', () => {
    const empty = assessDataGuardEvidence({ scope, finding, complete: true, evidence: [] });
    expect(empty.card).toContain('No CI evidence');
    expect(empty.summary).toContain('No CI evidence');
    const partial = assessDataGuardEvidence({ scope, finding, complete: false, evidence: [] });
    expect(partial.card).toContain('unknown');
    expect(partial.summary).toContain('unknown');
  });
  it('rejects mismatched scopes, head, malformed levels, and already elevated baselines', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { evidenceLevel: 'runtime_verified' },
      { evidenceRef: '' },
    ]) {
      expect(() =>
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...evidence, ...change }],
        }),
      ).toThrow();
    }
    expect(() =>
      assessDataGuardEvidence({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        complete: true,
        evidence: [],
      }),
    ).toThrow();
    expect(() =>
      assessDataGuardEvidence({
        scope,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
        complete: true,
        evidence: [],
      }),
    ).toThrow();
  });
});
