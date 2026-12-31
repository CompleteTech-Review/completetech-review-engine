import { describe, expect, it } from 'vitest';
import { evaluateSupplyShieldCi, evaluateSupplyShieldFindingCi } from '../src/supply-shield-ci.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const identity = { id: 'finding-1', headSha: scope.headSha };
const baseFinding = {
  id: identity.id,
  fingerprint: 'fp-1',
  agentId: 'supply-shield',
  title: 'Dependency needs attention',
  body: 'The package is affected.',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'package-lock.json',
  status: 'open',
  headSha: scope.headSha,
  subject: 'example-package@1.0.0',
  recommendation: 'Upgrade to a fixed version.',
};
const observation = {
  ...scope,
  findingId: identity.id,
  tier: 1,
  kind: 'cosign-verification',
  source: 'test',
  outcome: 'reproduced',
};
const evaluate = (
  finding: unknown,
  evidence: unknown[] = [observation],
  complete = true,
  bound = identity,
) => evaluateSupplyShieldFindingCi(scope, bound, finding, { scope, complete, evidence });

const kinds = [
  ['vulnerable-dependency', 'static_tool'],
  ['provenance-gap', 'runtime_verified'],
  ['upgrade-recommendation', 'model_inferred'],
] as const;

describe('SupplyShield kind-specific CI evidence', () => {
  it.each(kinds)('applies the %s ceiling to test and runtime observations', (kind, ceiling) => {
    const finding = {
      ...baseFinding,
      kind,
      evidenceLevel: kind === 'upgrade-recommendation' ? 'model_inferred' : 'static_tool',
    };
    for (const source of ['test', 'runtime'] as const) {
      const result = evaluate(finding, [{ ...observation, source }]);
      expect(result.evidenceLevel).toBe(
        kind === 'vulnerable-dependency' || kind === 'upgrade-recommendation'
          ? ceiling
          : source === 'runtime'
            ? ceiling
            : 'test_reproduced',
      );
      expect(result.card).toBe('SupplyShield CI evidence is available.');
      expect(result.summary).toBe(result.card);
      expect(result.finding).toMatchObject({ ...finding, evidenceLevel: result.evidenceLevel });
    }
  });

  it('retains valid stronger evidence up to the kind ceiling and preserves finding fields', () => {
    const provenance = evaluate(
      { ...baseFinding, kind: 'provenance-gap', evidenceLevel: 'test_reproduced' },
      [{ ...observation, kind: 'built-image-scan', tier: 2, source: 'runtime' }],
    );
    expect(provenance.evidenceLevel).toBe('runtime_verified');
    expect(provenance.finding).toMatchObject({
      title: baseFinding.title,
      subject: baseFinding.subject,
    });

    const alreadyRuntimeVerified = evaluate(
      { ...baseFinding, kind: 'provenance-gap', evidenceLevel: 'runtime_verified' },
      [{ ...observation, source: 'test' }],
    );
    expect(alreadyRuntimeVerified.evidenceLevel).toBe('runtime_verified');

    const vulnerable = evaluate(
      { ...baseFinding, kind: 'vulnerable-dependency', evidenceLevel: 'static_tool' },
      [{ ...observation, kind: 'built-image-scan', tier: 2, source: 'runtime' }],
    );
    expect(vulnerable.evidenceLevel).toBe('static_tool');
    expect(vulnerable.finding.evidenceLevel).toBe('static_tool');
  });

  it('requires independent identity and matching artifact finding association', () => {
    expect(() =>
      evaluate({ ...baseFinding, kind: 'vulnerable-dependency' }, [observation], true, {
        ...identity,
        id: 'other',
      }),
    ).toThrow('SupplyShield finding identity mismatch');
    expect(() => evaluate({ ...baseFinding, id: 'other', kind: 'vulnerable-dependency' })).toThrow(
      'SupplyShield finding identity mismatch',
    );
    const unrelated = evaluate({ ...baseFinding, kind: 'vulnerable-dependency' }, [
      { ...observation, findingId: 'other' },
    ]);
    expect(unrelated.evidenceLevel).toBe('static_tool');
    expect(unrelated.card).toBe('SupplyShield CI evidence is available.');
    expect(unrelated.summary).toBe(unrelated.card);
  });

  it('preserves unknown availability for incomplete snapshots without promotion', () => {
    const result = evaluate(
      { ...baseFinding, kind: 'provenance-gap' },
      [{ ...observation, source: 'runtime' }],
      false,
    );
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toBe('SupplyShield CI evidence availability is unknown.');
    expect(result.summary).toBe(result.card);
  });

  it('keeps card and summary availability identical to the generic path', () => {
    const finding = { ...baseFinding, kind: 'provenance-gap' };
    const snapshot = { scope, complete: true, evidence: [] };
    const typed = evaluateSupplyShieldFindingCi(scope, identity, finding, snapshot);
    const generic = evaluateSupplyShieldCi(
      scope,
      { id: identity.id, headSha: identity.headSha, evidenceLevel: finding.evidenceLevel },
      snapshot,
    );
    expect(typed.card).toBe('No SupplyShield CI evidence is available.');
    expect(typed.card).toBe(generic.card);
    expect(typed.summary).toBe(generic.summary);
  });

  it('rejects findings that exceed their declared kind ceiling before assessment', () => {
    expect(() =>
      evaluate({
        ...baseFinding,
        kind: 'vulnerable-dependency',
        evidenceLevel: 'runtime_verified',
      }),
    ).toThrow();
    expect(() =>
      evaluate({
        ...baseFinding,
        kind: 'upgrade-recommendation',
        evidenceLevel: 'test_reproduced',
      }),
    ).toThrow();
  });
});
