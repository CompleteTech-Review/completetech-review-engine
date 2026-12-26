import { describe, expect, it } from 'vitest';
import { assessTrustKeeperCi } from '../src/trust-keeper-ci.js';

const scope = { installationId: 42, repositoryId: 99, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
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
      card: 'No matching CI evidence reproduced this finding.',
      summary: 'No matching CI evidence reproduced this finding.',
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
  it('rejects a finding from a different head even when its ID matches', () => {
    expect(() =>
      assessTrustKeeperCi(scope, { ...finding, headSha: 'b'.repeat(40) }, [evidence]),
    ).toThrow();
  });
  it('compares finding IDs without changing whitespace', () => {
    expect(
      assessTrustKeeperCi(scope, finding, [{ ...evidence, findingId: 'finding-1 ' }]).evidenceLevel,
    ).toBe('static_tool');
    expect(
      assessTrustKeeperCi(scope, { ...finding, id: 'finding-1 ' }, [evidence]).evidenceLevel,
    ).toBe('static_tool');
  });
  it('describes an available negative result without denying that evidence exists', () => {
    expect(
      assessTrustKeeperCi(scope, finding, [{ ...evidence, outcome: 'not_reproduced' }]),
    ).toEqual({
      evidenceLevel: 'static_tool',
      card: 'No matching CI evidence reproduced this finding.',
      summary: 'No matching CI evidence reproduced this finding.',
    });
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
