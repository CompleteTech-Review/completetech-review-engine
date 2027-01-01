import { describe, expect, it } from 'vitest';
import { compareScenarioRequirementLinks } from '../src/scenario-link-retargeting.js';

const targetA = { kind: 'issue' as const, identifier: 'acme/shop#41', source: 'issue-link' };
const targetB = {
  kind: 'project_requirement' as const,
  identifier: 'acme/roadmap/REQ-7',
  source: 'project-field',
};
const scenario = (
  identity: string,
  path: string,
  line: number,
  references: { kind: 'issue' | 'project_requirement'; identifier: string }[],
  name = identity,
) => ({ identity, path, line, name, references });
const ref = (target: typeof targetA | typeof targetB) => ({
  kind: target.kind,
  identifier: target.identifier,
});
const snapshot = (
  scenarios: ReturnType<typeof scenario>[],
  authorizedTargets = [targetA, targetB],
  inventoryComplete = true,
) => ({ scenarios, authorizedTargets, inventoryComplete });

describe('scenario requirement link retargeting', () => {
  it('reports two retained scenarios exchanging links even though both targets remain covered', () => {
    const result = compareScenarioRequirementLinks({
      base: snapshot([
        scenario('order', 'features/orders.feature', 10, [ref(targetA)]),
        scenario('cancel', 'features/orders.feature', 20, [ref(targetB)]),
      ]),
      head: snapshot([
        scenario('order', 'features/orders.feature', 10, [ref(targetB)]),
        scenario('cancel', 'features/orders.feature', 20, [ref(targetA)]),
      ]),
    });
    expect(result.changed).toHaveLength(2);
    expect(result.changed.map((row) => [row.identity, row.added, row.removed])).toEqual([
      ['cancel', [targetA], [targetB]],
      ['order', [targetB], [targetA]],
    ]);
    expect(result.unknown).toEqual([]);
    expect(result.changed.every((row) => row.evidenceLevel === 'model_inferred')).toBe(true);
  });

  it('keeps a file move with the same stable identity as a retained scenario', () => {
    const result = compareScenarioRequirementLinks({
      base: snapshot([scenario('order', 'features/old.feature', 8, [ref(targetA)])]),
      head: snapshot([scenario('order', 'features/new.feature', 3, [ref(targetB)])]),
    });
    expect(result.changed).toEqual([
      expect.objectContaining({
        identity: 'order',
        previous: expect.objectContaining({ path: 'features/old.feature', line: 8 }),
        current: expect.objectContaining({ path: 'features/new.feature', line: 3 }),
        added: [targetB],
        removed: [targetA],
      }),
    ]);
  });

  it('deduplicates reordered duplicate references', () => {
    const duplicate = [ref(targetA), ref(targetB), ref(targetA)];
    const result = compareScenarioRequirementLinks({
      base: snapshot([scenario('order', 'features/orders.feature', 10, duplicate)]),
      head: snapshot([scenario('order', 'features/orders.feature', 10, [...duplicate].reverse())]),
    });
    expect(result.changed).toEqual([]);
    expect(result.unknown).toEqual([]);
  });

  it('treats unauthorized references as unknown', () => {
    const unauthorized = { kind: 'issue' as const, identifier: 'other/repo#99' };
    const result = compareScenarioRequirementLinks({
      base: snapshot([scenario('order', 'features/orders.feature', 10, [ref(targetA)])]),
      head: snapshot([scenario('order', 'features/orders.feature', 10, [unauthorized])]),
    });
    expect(result.changed).toEqual([]);
    expect(result.unknown).toEqual([
      expect.objectContaining({ identity: 'order', reason: 'unresolved-reference' }),
    ]);
  });

  it('shares an unchanged association across multiple scenarios without inventing changes', () => {
    const result = compareScenarioRequirementLinks({
      base: snapshot([
        scenario('one', 'features/a.feature', 1, [ref(targetA)]),
        scenario('two', 'features/b.feature', 1, [ref(targetA)]),
      ]),
      head: snapshot([
        scenario('one', 'features/a.feature', 1, [ref(targetA)]),
        scenario('two', 'features/b.feature', 1, [ref(targetA)]),
      ]),
    });
    expect(result.changed).toEqual([]);
    expect(result.unknown).toEqual([]);
  });

  it('treats source ambiguity and incomplete inventories as unknown', () => {
    const ambiguous = compareScenarioRequirementLinks({
      base: snapshot([scenario('order', 'features/orders.feature', 10, [ref(targetA)])]),
      head: snapshot(
        [scenario('order', 'features/orders.feature', 10, [ref(targetA)])],
        [targetA, { ...targetA, source: 'second-authorized-link' }, targetB],
      ),
    });
    expect(ambiguous.changed).toEqual([]);
    expect(ambiguous.unknown[0]).toMatchObject({ identity: 'order', reason: 'ambiguous-target' });

    const incomplete = compareScenarioRequirementLinks({
      base: snapshot([scenario('order', 'features/orders.feature', 10, [ref(targetA)])]),
      head: snapshot(
        [scenario('order', 'features/orders.feature', 10, [ref(targetB)])],
        [targetA, targetB],
        false,
      ),
    });
    expect(incomplete.changed).toEqual([]);
    expect(incomplete.unknown[0]).toMatchObject({
      identity: 'order',
      reason: 'incomplete-inventory',
    });
  });

  it('sorts locations and rejects duplicate identities', () => {
    expect(() =>
      compareScenarioRequirementLinks({
        base: snapshot([
          scenario('same', 'features/a.feature', 1, [ref(targetA)]),
          scenario('same', 'features/b.feature', 2, [ref(targetA)]),
        ]),
        head: snapshot([]),
      }),
    ).toThrow();
  });
});
