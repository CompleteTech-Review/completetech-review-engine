import { describe, expect, it } from 'vitest';
import { compareRequirementScenarioCoverage } from '../src/scenario-coverage-loss.js';

const target = {
  kind: 'project_requirement' as const,
  identifier: 'acme/roadmap/REQ-7',
  source: 'project-field',
};
const scenario = (line: number, identifier = target.identifier, source?: string) => ({
  path: 'features/orders.feature',
  line,
  name: `scenario ${line}`,
  references: [{ kind: 'project_requirement' as const, identifier, ...(source ? { source } : {}) }],
});
const compare = (
  previousScenarios: ReturnType<typeof scenario>[],
  headScenarios: ReturnType<typeof scenario>[],
  previousTargets = [target],
  headTargets = [target],
  headComplete = true,
) =>
  compareRequirementScenarioCoverage({
    previous: {
      scenarios: previousScenarios,
      authorizedTargets: previousTargets,
      inventoryComplete: true,
    },
    head: {
      scenarios: headScenarios,
      authorizedTargets: headTargets,
      inventoryComplete: headComplete,
    },
  });

describe('requirement scenario coverage loss', () => {
  it('does not report loss when two scenario references drop to one', () => {
    const result = compare([scenario(10), scenario(20)], [scenario(10)]);
    expect(result.losses).toEqual([]);
  });

  it('reports a retained requirement losing its last scenario reference with previous coordinates', () => {
    const result = compare([scenario(20)], []);
    expect(result.losses).toEqual([
      expect.objectContaining({
        kind: target.kind,
        identifier: target.identifier,
        source: target.source,
        reason: 'last-scenario-reference-lost',
        previousScenarios: [
          expect.objectContaining({
            path: 'features/orders.feature',
            line: 20,
            scenario: 'scenario 20',
          }),
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('does not report a loss when a scenario moves and remains linked', () => {
    expect(compare([scenario(10)], [scenario(30)]).losses).toEqual([]);
  });

  it('does not infer loss when equal identifiers from different sources are ambiguous', () => {
    const other = { ...target, source: 'linked-issue' };
    const previousTargets = [target, other];
    const headTargets = [target, other];
    const previous = [
      scenario(10, target.identifier, target.source),
      scenario(20, other.identifier, other.source),
    ];
    const head = [scenario(10, target.identifier, target.source)];
    expect(compare(previous, head, previousTargets, headTargets).losses).toEqual([]);
  });

  it('distinguishes removal from authorized inventory from a lost link', () => {
    const removed = compare([scenario(10)], [], [target], []);
    expect(removed.losses[0]).toMatchObject({ reason: 'removed-from-authorized-inventory' });
    const unlinked = compare([scenario(10)], []);
    expect(unlinked.losses[0]).toMatchObject({ reason: 'last-scenario-reference-lost' });
  });

  it('does not infer a loss from an ambiguous head target', () => {
    const conflicting = [target, { ...target, source: 'linked-issue' }];
    expect(compare([scenario(10)], [], [target], conflicting).losses).toEqual([]);
  });

  it('does not infer a loss from an incomplete head inventory', () => {
    expect(compare([scenario(10)], [], [target], [target], false).losses).toEqual([]);
  });

  it('does not infer loss when previous coverage was ambiguous', () => {
    const conflicting = [target, { ...target, source: 'linked-issue' }];
    expect(compare([scenario(10)], [], conflicting, [target]).losses).toEqual([]);
  });
});
