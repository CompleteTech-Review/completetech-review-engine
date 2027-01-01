import { describe, expect, it } from 'vitest';
import {
  compareGherkinAssertionTraceLoss,
  type GherkinAssertionScenario,
} from '../src/gherkin-assertion-trace-loss.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

const target: AuthorizedRequirementTraceTarget = {
  kind: 'project_requirement',
  identifier: 'acme/roadmap/REQ-1',
  source: 'project',
};
const tagged = [{ kind: target.kind, identifier: target.identifier }];
const step = (
  line: number,
  keyword: GherkinAssertionScenario['steps'][number]['keyword'],
  resolvedKeyword: GherkinAssertionScenario['steps'][number]['resolvedKeyword'] = keyword ===
    'given' ||
  keyword === 'when' ||
  keyword === 'then'
    ? keyword
    : 'unknown',
) => ({ line, keyword, resolvedKeyword });
const scenario = (
  id: string,
  line: number,
  steps: GherkinAssertionScenario['steps'],
  references = tagged,
): GherkinAssertionScenario => ({
  id,
  path: 'features/orders.feature',
  line,
  name: `Scenario ${id}`,
  references,
  steps,
});
const compare = (
  previous: GherkinAssertionScenario[],
  head: GherkinAssertionScenario[],
  options: { previousComplete?: boolean; headComplete?: boolean } = {},
) =>
  compareGherkinAssertionTraceLoss({
    previous: {
      scenarios: previous,
      authorizedTargets: [target],
      inventoryComplete: options.previousComplete ?? true,
      parseComplete: true,
      dialectKnown: true,
    },
    head: {
      scenarios: head,
      authorizedTargets: [target],
      inventoryComplete: options.headComplete ?? true,
      parseComplete: true,
      dialectKnown: true,
    },
  });

describe('Gherkin assertion trace loss', () => {
  it('reports scenario assertion loss while retaining locations and a sibling assertion', () => {
    const result = compare(
      [
        scenario('card', 10, [step(11, 'when'), step(12, 'then'), step(13, 'then')]),
        scenario('bank', 20, [step(21, 'when'), step(22, 'then')]),
      ],
      [
        scenario('card', 30, [step(31, 'when')]),
        scenario('bank', 40, [step(41, 'when'), step(42, 'then')]),
      ],
    );
    expect(result.scenarioLosses).toEqual([
      expect.objectContaining({
        scenarioId: 'card',
        requirementHasOtherOutcome: true,
        previousLocation: {
          id: 'card',
          path: 'features/orders.feature',
          line: 10,
          name: 'Scenario card',
        },
        headLocation: {
          id: 'card',
          path: 'features/orders.feature',
          line: 30,
          name: 'Scenario card',
        },
      }),
    ]);
    expect(result.requirementLosses).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
  });

  it('reports whole requirement assertion loss when all tagged assertion scenarios disappear or lose Then', () => {
    const result = compare(
      [scenario('one', 5, [step(6, 'then')]), scenario('two', 15, [step(16, 'then')])],
      [scenario('one', 25, [step(26, 'when')])],
    );
    expect(result.requirementLosses).toEqual([
      expect.objectContaining({
        reason: 'all-assertion-scenarios-lost',
        previousAssertionScenarios: [
          expect.objectContaining({ path: 'features/orders.feature', line: 5 }),
          expect.objectContaining({ path: 'features/orders.feature', line: 15 }),
        ],
        headScenarios: [expect.objectContaining({ path: 'features/orders.feature', line: 25 })],
      }),
    ]);
  });

  it('counts inherited And and But in the phase resolved by the caller', () => {
    const previous = scenario('outline-row', 9, [
      step(10, 'when'),
      step(11, 'then'),
      step(12, 'and', 'then'),
      step(13, 'but', 'then'),
    ]);
    const head = scenario('outline-row', 19, [step(20, 'when'), step(21, 'and', 'when')]);
    const result = compare([previous], [head]);
    expect(result.scenarioLosses).toHaveLength(1);
    expect(result.requirementLosses).toHaveLength(1);
  });

  it('keeps no runnable outline rows and incomplete inventories unknown', () => {
    const empty = compare([scenario('row', 5, [step(6, 'then')])], [], { headComplete: true });
    expect(empty.requirementLosses[0]?.status).toBe('lost');
    const incomplete = compare([scenario('row', 5, [step(6, 'then')])], [], {
      headComplete: false,
    });
    expect(incomplete.requirementLosses).toEqual([]);
    expect(incomplete.unknown).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'incomplete-inventory' })]),
    );
  });

  it('treats removed tags and ambiguous step context as unknown', () => {
    const removedTag = compare(
      [scenario('same', 5, [step(6, 'then')])],
      [scenario('same', 15, [step(16, 'when')], [])],
    );
    expect(removedTag.requirementLosses).toEqual([]);
    expect(removedTag.unknown).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'tag-removed' })]),
    );

    const ambiguous = compare(
      [scenario('same', 5, [step(6, 'then')])],
      [scenario('same', 15, [step(16, 'and', 'unknown')])],
    );
    expect(ambiguous.requirementLosses).toEqual([]);
    expect(ambiguous.unknown).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'unresolved-step-context' })]),
    );
  });

  it('keeps incomplete parse and unknown dialect input unknown', () => {
    const base = scenario('same', 5, [step(6, 'then')]);
    const parseIncomplete = compareGherkinAssertionTraceLoss({
      previous: {
        scenarios: [base],
        authorizedTargets: [target],
        inventoryComplete: true,
        parseComplete: true,
        dialectKnown: true,
      },
      head: {
        scenarios: [{ ...base, line: 15, steps: [step(16, 'when')], parseComplete: false }],
        authorizedTargets: [target],
        inventoryComplete: true,
        parseComplete: true,
        dialectKnown: true,
      },
    });
    expect(parseIncomplete.requirementLosses).toEqual([]);
    expect(parseIncomplete.unknown).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'incomplete-input', stage: 'head' }),
      ]),
    );
    const unknownDialect = compareGherkinAssertionTraceLoss({
      previous: {
        scenarios: [base],
        authorizedTargets: [target],
        inventoryComplete: true,
        parseComplete: true,
        dialectKnown: true,
      },
      head: {
        scenarios: [{ ...base, line: 15, steps: [step(16, 'when')], dialectKnown: false }],
        authorizedTargets: [target],
        inventoryComplete: true,
        parseComplete: true,
        dialectKnown: true,
      },
    });
    expect(unknownDialect.requirementLosses).toEqual([]);
    expect(unknownDialect.unknown).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'incomplete-input', stage: 'head' }),
      ]),
    );
  });

  it('keeps full feature and scenario locations in before and after inventories', () => {
    const result = compare(
      [scenario('same', 5, [step(6, 'then')])],
      [scenario('same', 15, [step(16, 'then')])],
    );
    expect(result.requirements[0]).toMatchObject({
      previous: { assertionScenarios: [{ path: 'features/orders.feature', line: 5 }] },
      head: { assertionScenarios: [{ path: 'features/orders.feature', line: 15 }] },
    });
  });
});
