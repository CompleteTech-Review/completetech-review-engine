import { describe, expect, it } from 'vitest';
import { assessTrustKeeperCi } from '../src/trust-keeper-ci.js';

const scope = { installationId: 42, repositoryId: 99, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  findingId: finding.id,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'reproduced' as const,
};

describe('TrustKeeper CI assessment', () => {
  it('reports missing CI evidence in both card and summary', () => {
    expect(assessTrustKeeperCi(scope, finding, [])).toEqual({
      evidenceLevel: 'static_tool',
      card: 'No CI evidence is available for this finding.',
      summary: 'No CI evidence is available for this finding.',
    });
  });
  it('raises only for independently matched, reproduced evidence at the same scope', () => {
    expect(assessTrustKeeperCi(scope, finding, [evidence]).evidenceLevel).toBe('test_reproduced');
    expect(
      assessTrustKeeperCi(scope, finding, [{ ...evidence, source: 'runtime', tier: 2 }])
        .evidenceLevel,
    ).toBe('runtime_verified');
    for (const other of [
      { ...evidence, findingId: 'other' },
      { ...evidence, installationId: 43 },
      { ...evidence, repositoryId: 98 },
      { ...evidence, headSha: 'b'.repeat(40) },
      { ...evidence, outcome: 'not_reproduced' },
      { ...evidence, tier: 0 },
    ]) {
      expect(assessTrustKeeperCi(scope, finding, [other]).evidenceLevel).toBe('static_tool');
    }
  });
  it('preserves a higher existing level and chooses the strongest match regardless of order', () => {
    const runtime = { ...evidence, source: 'runtime' as const, tier: 2 as const };
    expect(assessTrustKeeperCi(scope, finding, [runtime, evidence]).evidenceLevel).toBe(
      'runtime_verified',
    );
    expect(
      assessTrustKeeperCi(scope, { ...finding, evidenceLevel: 'runtime_verified' }, [evidence])
        .evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('fails closed on malformed scope and evidence', () => {
    expect(() => assessTrustKeeperCi({ ...scope, headSha: 'bad' }, finding, [])).toThrow();
    expect(() => assessTrustKeeperCi(scope, finding, [{ ...evidence, source: 'model' }])).toThrow();
  });
});
