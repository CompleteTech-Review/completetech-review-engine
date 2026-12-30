import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateSupplyShieldCi } from '../src/supply-shield-ci.js';

type Observation = {
  digest: string;
  repository: string;
  headSha: string;
  findingId: string;
  kind: 'cosign-verification' | 'built-image-scan';
  source: 'test' | 'runtime';
  outcome: 'reproduced' | 'not_reproduced';
};
type Fixture = {
  scope: {
    installationId: number;
    repositoryId: number;
    repository: string;
    headSha: string;
  };
  artifacts: { name: string; digest: string; findingId: string }[];
  scenarios: {
    id: string;
    findingId: string;
    complete: boolean;
    observations: Observation[];
    expectedLevel: 'static_tool' | 'test_reproduced' | 'runtime_verified';
    expectedAvailability?: 'unknown';
  }[];
};

const fixture = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evidence/supply-artifact-correlation.json', import.meta.url),
    'utf8',
  ),
) as Fixture;

function correlate(
  expected: Fixture['artifacts'],
  repository: string,
  headSha: string,
  findingId: string,
  observations: Observation[],
  complete: boolean,
) {
  let accepted = complete;
  const evidence = [];
  for (const observation of observations) {
    const artifact = expected.find((candidate) => candidate.digest === observation.digest);
    if (
      !artifact ||
      observation.repository !== repository ||
      observation.headSha !== headSha ||
      artifact.findingId !== observation.findingId ||
      observation.findingId !== findingId
    ) {
      accepted = false;
      continue;
    }
    evidence.push({
      installationId: fixture.scope.installationId,
      repositoryId: fixture.scope.repositoryId,
      headSha,
      findingId: observation.findingId,
      tier: observation.kind === 'cosign-verification' ? 1 : 2,
      kind: observation.kind,
      source: observation.source,
      outcome: observation.outcome,
    });
  }
  return { complete: accepted, evidence };
}

function evaluate(scenario: Fixture['scenarios'][number], observations = scenario.observations) {
  const correlated = correlate(
    fixture.artifacts,
    fixture.scope.repository,
    fixture.scope.headSha,
    scenario.findingId,
    observations,
    scenario.complete,
  );
  return evaluateSupplyShieldCi(
    {
      installationId: fixture.scope.installationId,
      repositoryId: fixture.scope.repositoryId,
      headSha: fixture.scope.headSha,
    },
    { id: scenario.findingId, headSha: fixture.scope.headSha, evidenceLevel: 'static_tool' },
    {
      scope: {
        installationId: fixture.scope.installationId,
        repositoryId: fixture.scope.repositoryId,
        headSha: fixture.scope.headSha,
      },
      ...correlated,
    },
  );
}

describe('SupplyShield upstream artifact correlation', () => {
  it('uses independent artifact references and synthetic observations for all scenarios', () => {
    expect(new Set(fixture.artifacts.map(({ digest }) => digest)).size).toBe(2);
    expect(fixture.artifacts.map(({ findingId }) => findingId)).toEqual([
      'finding-api',
      'finding-worker',
    ]);
    for (const scenario of fixture.scenarios) {
      const result = evaluate(scenario);
      expect(result.evidenceLevel, scenario.id).toBe(scenario.expectedLevel);
      if (scenario.expectedAvailability === 'unknown') {
        expect(result.card).toBe('SupplyShield CI evidence availability is unknown.');
        expect(result.summary).toBe(result.card);
      }
    }
  });

  it.each([
    [
      'digest',
      { digest: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' },
    ],
    ['repository', { repository: 'example/other' }],
    ['head', { headSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }],
    ['finding', { findingId: 'finding-worker' }],
  ])('treats a mismatched %s as incomplete and cannot infer absence', (_label, change) => {
    const control = fixture.scenarios.find(({ id }) => id === 'matching-api-image-control')!;
    const result = evaluate(control, [{ ...control.observations[0]!, ...change }]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toBe('SupplyShield CI evidence availability is unknown.');
  });

  it('does not let an incomplete stream establish absence', () => {
    const control = fixture.scenarios.find(({ id }) => id === 'matching-api-image-control')!;
    const result = evaluate({ ...control, complete: false }, []);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toBe('SupplyShield CI evidence availability is unknown.');
  });
});
