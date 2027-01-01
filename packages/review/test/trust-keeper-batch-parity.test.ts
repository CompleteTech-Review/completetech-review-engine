import { describe, expect, it } from 'vitest';
import { assessTrustKeeperCi, assessTrustKeeperCiSnapshot } from '../src/trust-keeper-ci.js';

const scope = { installationId: 42, repositoryId: 99, headSha: 'a'.repeat(40) };
const headSha = scope.headSha;
const finding = (
  id: string,
  evidenceLevel:
    'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified' = 'model_inferred',
) => ({
  id,
  headSha,
  evidenceLevel,
});
const observation = (findingId: string, overrides: Record<string, unknown> = {}) => ({
  ...scope,
  findingId,
  tier: 1,
  source: 'test',
  outcome: 'reproduced',
  ...overrides,
});

describe('TrustKeeper snapshot batch parity', () => {
  it('matches single-finding ranks across mixed scoped evidence and preserves snapshot availability', () => {
    const findings = [
      finding('alpha'),
      finding('beta', 'runtime_verified'),
      finding('gamma', 'static_tool'),
      finding('delta'),
    ];
    const evidence = [
      observation('alpha', { source: 'runtime', tier: 2 }),
      observation('alpha'),
      observation('beta', { outcome: 'not_reproduced' }),
      observation('gamma', { outcome: 'not_reproduced' }),
      observation('delta', { tier: 0, source: 'runtime' }),
      observation('unrelated'),
      observation('alpha', { headSha: 'b'.repeat(40), source: 'runtime', tier: 2 }),
      observation('alpha', { repositoryId: 100, source: 'runtime', tier: 2 }),
    ];
    const batch = assessTrustKeeperCiSnapshot({ scope, findings, evidence, complete: true });
    for (const item of findings) {
      const single = assessTrustKeeperCi(scope, item, evidence);
      expect(batch.findings.find((result) => result.id === item.id)?.evidenceLevel).toBe(
        single.evidenceLevel,
      );
    }
    expect(batch.findings.map(({ card }) => card)).toEqual([
      'Matching CI evidence reproduced this finding.',
      'CI evidence is available, but none reproduces this finding.',
      'CI evidence is available, but none reproduces this finding.',
      'CI evidence is available, but none reproduces this finding.',
    ]);
    expect(batch.summary).toBe('Matching CI evidence reproduced one or more findings.');
  });

  it('keeps unknown and confirmed absence semantics with only out-of-scope or Tier 0 observations', () => {
    const evidence = [
      observation('target', { tier: 0 }),
      observation('target', { installationId: 43 }),
      observation('target', { repositoryId: 100 }),
      observation('target', { headSha: 'b'.repeat(40) }),
    ];
    for (const [complete, message] of [
      [false, 'CI evidence availability is unknown.'],
      [true, 'No CI evidence is available for this review.'],
    ] as const) {
      const result = assessTrustKeeperCiSnapshot({
        scope,
        findings: [finding('target')],
        evidence,
        complete,
      });
      expect(result.findings[0]).toMatchObject({ card: message, summary: message });
      expect(result.summary).toBe(message);
    }
  });

  it('indexes strongest matches across 1,000 findings and 10,000 shuffled observations', () => {
    const findings = Array.from({ length: 1000 }, (_, index) => finding(`finding-${index}`));
    const evidence = Array.from({ length: 10000 }, (_, index) => {
      const findingIndex =
        index === 9_999 ? 999 : index === 8_000 ? 0 : index < 1000 ? index : (index * 613) % 1000;
      const strongest = index === 9_999 || index === 8_000;
      return observation(`finding-${findingIndex}`, {
        source: strongest ? 'runtime' : index % 2 ? 'test' : 'runtime',
        tier: strongest ? 2 : index % 2 ? 1 : 2,
        outcome: !strongest && index % 11 === 0 ? 'not_reproduced' : 'reproduced',
      });
    }).reverse();

    const result = assessTrustKeeperCiSnapshot({ scope, findings, evidence, complete: true });
    expect(result.findings).toHaveLength(1000);
    expect(result.findings[0]?.evidenceLevel).toBe('runtime_verified');
    expect(result.findings[999]?.evidenceLevel).toBe('runtime_verified');
    expect(
      result.findings.every(({ card }) => card === 'Matching CI evidence reproduced this finding.'),
    ).toBe(true);
    expect(result.summary).toBe('Matching CI evidence reproduced one or more findings.');
  });
});
