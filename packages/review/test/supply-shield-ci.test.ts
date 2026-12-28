import { describe, expect, it } from 'vitest';
import { evaluateSupplyShieldCi } from '../src/supply-shield-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const item = {
  ...scope,
  findingId: finding.id,
  tier: 1 as const,
  kind: 'cosign-verification' as const,
  source: 'test' as const,
  outcome: 'reproduced' as const,
};
const evaluate = (evidence: unknown[], complete = true) =>
  evaluateSupplyShieldCi(scope, finding, { scope, complete, evidence });

describe('SupplyShield CI evidence', () => {
  it('rejects blank links and keeps opaque IDs exact', () => {
    const assess = (id: string, findingId: string) =>
      evaluateSupplyShieldCi(
        scope,
        { ...finding, id },
        { scope, complete: true, evidence: [{ ...item, findingId }] },
      );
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
  it('raises only explicitly correlated reproduced evidence and preserves stronger levels', () => {
    expect(evaluate([item]).evidenceLevel).toBe('test_reproduced');
    expect(
      evaluate([{ ...item, kind: 'built-image-scan', tier: 2, source: 'runtime' }]).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      evaluate([
        { ...item, findingId: 'other' },
        { ...item, outcome: 'not_reproduced' },
      ]).evidenceLevel,
    ).toBe('static_tool');
    expect(
      evaluateSupplyShieldCi(
        scope,
        { ...finding, evidenceLevel: 'runtime_verified' },
        { scope, complete: true, evidence: [item] },
      ).evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('describes absent and incomplete evidence in both outputs without promotion', () => {
    const none = evaluate([]);
    expect(none.card).toBe('No SupplyShield CI evidence is available.');
    expect(none.summary).toBe(none.card);
    const unknown = evaluate([item], false);
    expect(unknown.card).toBe('SupplyShield CI evidence availability is unknown.');
    expect(unknown.summary).toBe(unknown.card);
    expect(unknown.evidenceLevel).toBe('static_tool');
  });
  it.each([{ installationId: 3 }, { repositoryId: 3 }, { headSha: 'b'.repeat(40) }])(
    'rejects scope mismatch %s',
    (change) => {
      expect(() => evaluate([{ ...item, ...change }])).toThrow();
      expect(() =>
        evaluateSupplyShieldCi(scope, finding, {
          scope: { ...scope, ...change },
          complete: true,
          evidence: [],
        }),
      ).toThrow();
    },
  );
  it('rejects an unrelated finding head, untrusted tier, kind and source', () => {
    expect(() =>
      evaluateSupplyShieldCi(
        scope,
        { ...finding, headSha: 'b'.repeat(40) },
        { scope, complete: true, evidence: [] },
      ),
    ).toThrow();
    for (const change of [
      { tier: 0 },
      { tier: 3 },
      { kind: 'other' },
      { source: 'model' },
      { outcome: 'passed' },
    ])
      expect(() => evaluate([{ ...item, ...change }])).toThrow();
  });
});
