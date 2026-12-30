import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  admitSupplyArtifactObservations,
  type SupplyArtifactObservation,
  type SupplyArtifactScope,
} from '../src/supply-artifact-admission.js';
import { evaluateSupplyShieldCi } from '../src/supply-shield-ci.js';

type Fixture = {
  scope: SupplyArtifactScope;
  artifacts: { name: string; digest: string; findingId: string }[];
  scenarios: {
    id: string;
    findingId: string;
    complete: boolean;
    observations: Omit<SupplyArtifactObservation, 'installationId' | 'repositoryId'>[];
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
const bindings = fixture.artifacts.map((artifact) => ({ ...artifact, ...fixture.scope }));
const normalize = (observation: Fixture['scenarios'][number]['observations'][number]) => ({
  ...observation,
  installationId: fixture.scope.installationId,
  repositoryId: fixture.scope.repositoryId,
});

function evaluate(scenario: Fixture['scenarios'][number], observations = scenario.observations) {
  const admitted = admitSupplyArtifactObservations(
    fixture.scope,
    bindings,
    observations.map(normalize),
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
      ...admitted,
    },
  );
}

describe('SupplyShield artifact admission', () => {
  it('replays the existing fixture without changing it', () => {
    expect(new Set(fixture.artifacts.map(({ digest }) => digest)).size).toBe(2);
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
    ['finding', { findingId: 'finding-missing' }],
    ['installation', { installationId: 42 }],
    ['repository id', { repositoryId: 903 }],
  ])('keeps a mismatched %s unknown', (_label, change) => {
    const control = fixture.scenarios[0]!;
    const observation = {
      ...normalize(control.observations[0]!),
      ...change,
    } as SupplyArtifactObservation;
    const result = admitSupplyArtifactObservations(fixture.scope, bindings, [observation], true);
    expect(result.complete).toBe(false);
  });

  it('handles one digest authorized for multiple findings independent of input order', () => {
    const shared = fixture.artifacts[0]!.digest;
    const scopedBindings = [
      { name: 'api-a', digest: shared, findingId: 'finding-api', ...fixture.scope },
      { name: 'api-b', digest: shared, findingId: 'finding-worker', ...fixture.scope },
    ];
    const observations = [
      normalize({
        digest: shared,
        repository: fixture.scope.repository,
        headSha: fixture.scope.headSha,
        findingId: 'finding-worker',
        kind: 'built-image-scan',
        source: 'runtime',
        outcome: 'reproduced',
      }),
      normalize({
        digest: shared,
        repository: fixture.scope.repository,
        headSha: fixture.scope.headSha,
        findingId: 'finding-api',
        kind: 'cosign-verification',
        source: 'test',
        outcome: 'reproduced',
      }),
    ];
    const forward = admitSupplyArtifactObservations(
      fixture.scope,
      scopedBindings,
      observations,
      true,
    );
    const reversed = admitSupplyArtifactObservations(
      fixture.scope,
      [...scopedBindings].reverse(),
      [...observations].reverse(),
      true,
    );
    expect(forward).toEqual(reversed);
    expect(forward.complete).toBe(true);
    expect(forward.evidence.map(({ findingId }) => findingId)).toEqual([
      'finding-api',
      'finding-worker',
    ]);
  });

  it('rejects same-head sibling bindings and unlinked observations', () => {
    const sibling = { ...fixture.scope, repositoryId: fixture.scope.repositoryId + 1 };
    const control = fixture.scenarios[0]!;
    const observation = normalize(control.observations[0]!);
    expect(
      admitSupplyArtifactObservations(
        fixture.scope,
        [{ ...bindings[0]!, ...sibling }],
        [observation],
        true,
      ).complete,
    ).toBe(false);
    expect(
      admitSupplyArtifactObservations(
        fixture.scope,
        bindings,
        [{ ...observation, findingId: 'unlinked' }],
        true,
      ).complete,
    ).toBe(false);
  });

  it('keeps empty complete snapshots complete and reports no evidence', () => {
    const empty = admitSupplyArtifactObservations(fixture.scope, bindings, [], true);
    expect(empty).toEqual({ complete: true, evidence: [] });
    const result = evaluate(fixture.scenarios[0]!, []);
    expect(result.card).toBe('No SupplyShield CI evidence is available.');
  });

  it('marks duplicate binding identities, observations and incomplete streams unknown', () => {
    const control = fixture.scenarios[0]!;
    const observation = normalize(control.observations[0]!);
    expect(
      admitSupplyArtifactObservations(
        fixture.scope,
        [bindings[0], bindings[0]],
        [observation],
        true,
      ).complete,
    ).toBe(false);
    expect(
      admitSupplyArtifactObservations(fixture.scope, bindings, [observation, observation], true)
        .complete,
    ).toBe(false);
    expect(admitSupplyArtifactObservations(fixture.scope, bindings, [], false).complete).toBe(
      false,
    );
    expect(admitSupplyArtifactObservations(fixture.scope, bindings, null, true)).toEqual({
      complete: false,
      evidence: [],
    });
  });
});
