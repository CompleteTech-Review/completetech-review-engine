import { describe, expect, it } from 'vitest';
import {
  GHERKIN_STEP_OUTCOMES_VERSION,
  compareGherkinStepOutcomes,
  type GherkinOutcomeScenario,
  type GherkinScenarioStep,
} from '../src/gherkin-step-outcomes.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

const issueTarget = (
  identifier: string,
  source = 'github-issue',
): AuthorizedRequirementTraceTarget => ({
  kind: 'issue',
  identifier,
  source,
});

const step = (
  line: number,
  keyword: GherkinScenarioStep['keyword'],
  resolvedKeyword: GherkinScenarioStep['resolvedKeyword'] = keyword === 'given' ||
  keyword === 'when' ||
  keyword === 'then'
    ? keyword
    : 'unknown',
): GherkinScenarioStep => ({ line, keyword, resolvedKeyword });

const scenario = (
  overrides: Partial<GherkinOutcomeScenario> & Pick<GherkinOutcomeScenario, 'id' | 'steps'>,
): GherkinOutcomeScenario => ({
  path: 'features/orders.feature',
  line: 10,
  name: `Scenario ${overrides.id}`,
  references: [{ kind: 'issue', identifier: 'acme/orders#42' }],
  ...overrides,
});

const compare = (
  previousScenarios: GherkinOutcomeScenario[],
  headScenarios: GherkinOutcomeScenario[],
  options: {
    previousTargets?: AuthorizedRequirementTraceTarget[];
    headTargets?: AuthorizedRequirementTraceTarget[];
    previousParseComplete?: boolean;
    headParseComplete?: boolean;
    previousDialectKnown?: boolean;
    headDialectKnown?: boolean;
    previousInventoryComplete?: boolean;
    headInventoryComplete?: boolean;
  } = {},
) =>
  compareGherkinStepOutcomes({
    previous: {
      scenarios: previousScenarios,
      authorizedTargets: options.previousTargets ?? [issueTarget('acme/orders#42')],
      inventoryComplete: options.previousInventoryComplete ?? true,
      parseComplete: options.previousParseComplete ?? true,
      dialectKnown: options.previousDialectKnown ?? true,
    },
    head: {
      scenarios: headScenarios,
      authorizedTargets: options.headTargets ?? [issueTarget('acme/orders#42')],
      inventoryComplete: options.headInventoryComplete ?? true,
      parseComplete: options.headParseComplete ?? true,
      dialectKnown: options.headDialectKnown ?? true,
    },
  });

describe('gherkin step outcomes', () => {
  it('handles multiple Then steps without reporting loss when one remains', () => {
    const prev = scenario({
      id: 'orders:checkout',
      steps: [step(11, 'given'), step(12, 'when'), step(13, 'then'), step(14, 'then')],
    });
    const next = scenario({
      id: 'orders:checkout',
      steps: [step(11, 'given'), step(12, 'when'), step(13, 'then')],
    });

    const result = compare([prev], [next]);
    expect(result.version).toBe(GHERKIN_STEP_OUTCOMES_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
    expect(result.losses).toEqual([]);
    expect(result.retainedWithOutcome).toEqual([
      expect.objectContaining({
        scenarioId: 'orders:checkout',
        kind: 'issue',
        identifier: 'acme/orders#42',
        source: 'github-issue',
        previousOutcomeStepCount: 2,
        headOutcomeStepCount: 1,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('reports loss when all multiple Then steps are removed from a retained scenario', () => {
    const prev = scenario({
      id: 'orders:checkout',
      steps: [step(11, 'given'), step(12, 'when'), step(13, 'then'), step(14, 'then')],
    });
    const next = scenario({
      id: 'orders:checkout',
      steps: [step(11, 'given'), step(12, 'when')],
    });

    const result = compare([prev], [next]);
    expect(result.retainedWithOutcome).toEqual([]);
    expect(result.losses).toEqual([
      expect.objectContaining({
        scenarioId: 'orders:checkout',
        kind: 'issue',
        identifier: 'acme/orders#42',
        source: 'github-issue',
        reason: 'all-outcome-steps-lost',
        previousOutcomeStepCount: 2,
        headOutcomeStepCount: 0,
        requirementHasOtherOutcome: false,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('distinguishes surviving alternatives within a requirement across scenarios', () => {
    const prevA = scenario({
      id: 'orders:checkout-card',
      line: 10,
      steps: [step(11, 'when'), step(12, 'then')],
    });
    const prevB = scenario({
      id: 'orders:checkout-bank',
      line: 20,
      steps: [step(21, 'when'), step(22, 'then')],
    });
    const nextA = scenario({
      id: 'orders:checkout-card',
      line: 10,
      steps: [step(11, 'when')],
    });
    const nextB = scenario({
      id: 'orders:checkout-bank',
      line: 20,
      steps: [step(21, 'when'), step(22, 'then')],
    });

    const result = compare([prevA, prevB], [nextA, nextB]);
    expect(result.retainedWithOutcome).toEqual([
      expect.objectContaining({
        scenarioId: 'orders:checkout-bank',
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.losses).toEqual([
      expect.objectContaining({
        scenarioId: 'orders:checkout-card',
        reason: 'all-outcome-steps-lost',
        requirementHasOtherOutcome: true,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('uses caller-resolved inherited And and But keywords for outcome detection', () => {
    const prev = scenario({
      id: 'orders:refund',
      steps: [
        step(11, 'given'),
        step(12, 'and', 'given'),
        step(13, 'when'),
        step(14, 'but', 'when'),
        step(15, 'then'),
        step(16, 'and', 'then'),
        step(17, 'but', 'then'),
      ],
    });
    // Primary Then removed, but inherited And/But outcome steps survive.
    const surviving = scenario({
      id: 'orders:refund',
      steps: [
        step(11, 'given'),
        step(12, 'when'),
        step(13, 'and', 'then'),
        step(14, 'but', 'then'),
      ],
    });
    expect(compare([prev], [surviving]).losses).toEqual([]);
    expect(compare([prev], [surviving]).retainedWithOutcome[0]).toMatchObject({
      previousOutcomeStepCount: 3,
      headOutcomeStepCount: 2,
    });

    // Only Given/When inherited And/But steps remain -> loss reported.
    const lost = scenario({
      id: 'orders:refund',
      steps: [
        step(11, 'given'),
        step(12, 'and', 'given'),
        step(13, 'when'),
        step(14, 'but', 'when'),
      ],
    });
    expect(compare([prev], [lost]).losses).toEqual([
      expect.objectContaining({
        scenarioId: 'orders:refund',
        previousOutcomeStepCount: 3,
        headOutcomeStepCount: 0,
      }),
    ]);
  });

  it('tracks renamed scenario titles and moved lines using stable normalized IDs', () => {
    const prev = scenario({
      id: 'feature/orders.feature::cancel-order',
      line: 10,
      name: 'Cancel an open order',
      steps: [step(11, 'when'), step(12, 'then')],
    });
    const next = scenario({
      id: 'feature/orders.feature::cancel-order',
      line: 42,
      name: 'Customer cancels an open order before shipment',
      steps: [step(43, 'when')],
    });

    const result = compare([prev], [next]);
    expect(result.losses).toEqual([
      expect.objectContaining({
        scenarioId: 'feature/orders.feature::cancel-order',
        previousLocation: {
          id: 'feature/orders.feature::cancel-order',
          path: 'features/orders.feature',
          line: 10,
          name: 'Cancel an open order',
        },
        headLocation: {
          id: 'feature/orders.feature::cancel-order',
          path: 'features/orders.feature',
          line: 42,
          name: 'Customer cancels an open order before shipment',
        },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('keeps same issue numbers in different repositories separate', () => {
    const targets = [issueTarget('acme/alpha#42'), issueTarget('acme/beta#42')];
    const prevA = scenario({
      id: 'alpha:42',
      line: 10,
      references: [{ kind: 'issue', identifier: 'acme/alpha#42' }],
      steps: [step(11, 'when'), step(12, 'then')],
    });
    const prevB = scenario({
      id: 'beta:42',
      line: 20,
      references: [{ kind: 'issue', identifier: 'acme/beta#42' }],
      steps: [step(21, 'when'), step(22, 'then')],
    });
    const nextA = scenario({ ...prevA, steps: [step(11, 'when')] });
    const nextB = scenario({ ...prevB, steps: [step(21, 'when'), step(22, 'then')] });

    const result = compare([prevA, prevB], [nextA, nextB], {
      previousTargets: targets,
      headTargets: targets,
    });
    expect(result.losses).toEqual([
      expect.objectContaining({
        scenarioId: 'alpha:42',
        identifier: 'acme/alpha#42',
        requirementHasOtherOutcome: false,
      }),
    ]);
    expect(result.retainedWithOutcome).toEqual([
      expect.objectContaining({
        scenarioId: 'beta:42',
        identifier: 'acme/beta#42',
      }),
    ]);
  });

  it('keeps incomplete parsing, unknown dialects, dynamic expansion, and unresolved keywords inconclusive', () => {
    const prev = scenario({
      id: 'orders:check',
      steps: [step(11, 'when'), step(12, 'then')],
    });
    const nextNoOutcome = scenario({
      id: 'orders:check',
      steps: [step(11, 'when')],
    });

    const incompleteParse = compare([prev], [nextNoOutcome], { headParseComplete: false });
    expect(incompleteParse.losses).toEqual([]);
    expect(incompleteParse.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'incomplete_parse', stage: 'head' }),
      ]),
    );

    const unknownDialect = compare([prev], [nextNoOutcome], { headDialectKnown: false });
    expect(unknownDialect.losses).toEqual([]);
    expect(unknownDialect.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'unknown_dialect', stage: 'head' }),
      ]),
    );

    const dynamicHead = compare([prev], [{ ...nextNoOutcome, dynamicExpansion: true }]);
    expect(dynamicHead.losses).toEqual([]);
    expect(dynamicHead.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'dynamic_expansion', stage: 'head' }),
      ]),
    );

    const unresolvedStep = compare(
      [prev],
      [scenario({ id: 'orders:check', steps: [step(11, 'and', 'unknown')] })],
    );
    expect(unresolvedStep.losses).toEqual([]);
    expect(unresolvedStep.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'unresolved_step_keyword', stage: 'head' }),
      ]),
    );
  });

  it('keeps ambiguous authorized requirement links inconclusive and ignores unauthorized targets', () => {
    const prev = scenario({
      id: 'orders:auth',
      references: [
        { kind: 'issue', identifier: 'acme/orders#42' },
        { kind: 'issue', identifier: 'acme/orders#99' },
      ],
      steps: [step(11, 'when'), step(12, 'then')],
    });
    const next = scenario({
      ...prev,
      steps: [step(11, 'when')],
    });

    const conflicting = [
      issueTarget('acme/orders#42', 'github-issue'),
      issueTarget('acme/orders#42', 'linked-project'),
    ];
    const result = compare([prev], [next], {
      previousTargets: conflicting,
      headTargets: conflicting,
    });
    expect(result.losses).toEqual([]);
    expect(result.retainedWithOutcome).toEqual([]);
    expect(result.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scenarioId: 'orders:auth',
          identifier: 'acme/orders#42',
          reason: 'ambiguous_link',
          stage: 'previous',
        }),
        expect.objectContaining({
          scenarioId: 'orders:auth',
          identifier: 'acme/orders#42',
          reason: 'ambiguous_link',
          stage: 'head',
        }),
      ]),
    );
  });

  it('does not correlate across changed authorized target sources or incomplete inventories', () => {
    const prev = scenario({
      id: 'orders:source-change',
      steps: [step(11, 'when'), step(12, 'then')],
    });
    const next = scenario({
      id: 'orders:source-change',
      steps: [step(11, 'when')],
    });

    const changedSource = compare([prev], [next], {
      previousTargets: [issueTarget('acme/orders#42', 'source-a')],
      headTargets: [issueTarget('acme/orders#42', 'source-b')],
    });
    expect(changedSource.losses).toEqual([]);

    const incompleteInventory = compare([prev], [next], {
      previousTargets: [],
      headTargets: [],
      headInventoryComplete: false,
    });
    expect(incompleteInventory.losses).toEqual([]);
    expect(incompleteInventory.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scenarioId: 'orders:source-change',
          identifier: 'acme/orders#42',
          reason: 'incomplete_inventory',
          stage: 'head',
        }),
      ]),
    );
  });

  it('rejects duplicate scenario IDs and contradictory primary keywords', () => {
    const s = scenario({ id: 'dup', steps: [step(11, 'then')] });
    expect(() => compare([s, { ...s, line: 20 }], [s])).toThrow(
      'Invalid gherkin step outcome input',
    );

    const contradictory = scenario({
      id: 'bad-keyword',
      steps: [{ line: 11, keyword: 'then', resolvedKeyword: 'given' }],
    });
    expect(() => compare([contradictory], [contradictory])).toThrow(
      'Invalid gherkin step outcome input',
    );
  });
});
