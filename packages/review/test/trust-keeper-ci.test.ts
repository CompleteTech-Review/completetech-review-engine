import { describe, expect, it } from 'vitest';
import { assessTrustKeeperCi, assessTrustKeeperCiSnapshot } from '../src/trust-keeper-ci.js';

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
  it('rejects blank links and keeps opaque IDs exact', () => {
    const assess = (id: string, findingId: string) =>
      assessTrustKeeperCi(scope, { ...finding, id }, [{ ...evidence, findingId }]);
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() => assess(blank, blank)).toThrow();
      expect(() => assess(blank, 'valid')).toThrow();
      expect(() => assess('valid', blank)).toThrow();
    }
    expect(assess('valid', 'valid').evidenceLevel).toBe('test_reproduced');
    expect(assess(' valid', 'valid').evidenceLevel).toBe('static_tool');
    expect(assess('valid', 'valid ').evidenceLevel).toBe('static_tool');
    expect(assess(' valid ', ' valid ').evidenceLevel).toBe('test_reproduced');
    expect(assess('x'.repeat(200), 'x'.repeat(200)).evidenceLevel).toBe('test_reproduced');
    expect(() => assess('x'.repeat(201), 'valid')).toThrow();
    expect(() => assess('valid', 'x'.repeat(201))).toThrow();
  });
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

describe('TrustKeeper CI snapshot availability', () => {
  const snapshot = (
    records: unknown[],
    complete: boolean,
    findings: Array<{
      id: string;
      headSha: string;
      evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
    }> = [finding],
  ) => assessTrustKeeperCiSnapshot({ scope, findings, evidence: records, complete });

  it('distinguishes confirmed absence from unknown availability in cards and summary', () => {
    for (const [complete, message] of [
      [true, 'No CI evidence is available for this review.'],
      [false, 'CI evidence availability is unknown.'],
    ] as const) {
      const result = snapshot([], complete);
      expect(result.findings[0]?.card).toBe(message);
      expect(result.findings[0]?.summary).toBe(message);
      expect(result.summary).toBe(message);
    }
  });

  it('uses only current-scope nonzero-tier records for availability', () => {
    const otherScopeRecords = [
      { ...evidence, installationId: 43 },
      { ...evidence, repositoryId: 100 },
      { ...evidence, headSha: 'b'.repeat(40) },
      { ...evidence, tier: 0 },
    ];
    const absent = snapshot(otherScopeRecords, true);
    expect(absent.findings[0]?.card).toBe('No CI evidence is available for this review.');
    expect(absent.summary).toBe('No CI evidence is available for this review.');

    const unrelated = snapshot(
      [...otherScopeRecords, { ...evidence, findingId: 'unrelated' }],
      true,
    );
    expect(unrelated.findings[0]?.card).toBe(
      'CI evidence is available, but none reproduces this finding.',
    );
    expect(unrelated.summary).toBe('CI evidence is available, but none reproduces these findings.');
  });

  it('reports negative outcomes and unrelated findings without promoting evidence', () => {
    for (const record of [
      { ...evidence, outcome: 'not_reproduced' as const },
      { ...evidence, findingId: 'unrelated' },
    ]) {
      const result = snapshot([record], true);
      expect(result.findings[0]).toMatchObject({
        evidenceLevel: 'static_tool',
        card: 'CI evidence is available, but none reproduces this finding.',
      });
      expect(result.summary).toBe('CI evidence is available, but none reproduces these findings.');
    }
  });

  it('keeps a matching result while preserving stronger prior evidence', () => {
    const result = snapshot([evidence], true, [{ ...finding, evidenceLevel: 'runtime_verified' }]);
    expect(result.findings[0]).toMatchObject({
      evidenceLevel: 'runtime_verified',
      card: 'Matching CI evidence reproduced this finding.',
    });
    expect(result.summary).toBe('Matching CI evidence reproduced one or more findings.');
  });

  it('rejects duplicate findings and findings from another head', () => {
    expect(() => snapshot([], true, [finding, finding])).toThrow();
    expect(() => snapshot([], true, [{ ...finding, headSha: 'b'.repeat(40) }])).toThrow();
  });
});
