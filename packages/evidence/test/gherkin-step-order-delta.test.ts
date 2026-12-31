import { describe, expect, it } from 'vitest';
import {
  GHERKIN_STEP_ORDER_DELTA_LIMITS,
  GHERKIN_STEP_ORDER_DELTA_VERSION,
  compareGherkinStepOrderDelta,
  type GherkinOrderedScenario,
  type GherkinOrderedStep,
} from '../src/gherkin-step-order-delta.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

const issueTarget = (
  identifier: string,
  source = 'github-issue',
): AuthorizedRequirementTraceTarget => ({
  kind: 'issue',
  identifier,
  source,
});

const projectTarget = (
  identifier: string,
  source = 'github-project',
): AuthorizedRequirementTraceTarget => ({
  kind: 'project_requirement',
  identifier,
  source,
});

const step = (
  id: string,
  line: number,
  keyword?: GherkinOrderedStep['keyword'],
  resolvedKeyword?: GherkinOrderedStep['resolvedKeyword'],
): GherkinOrderedStep => ({
  id,
  line,
  ...(keyword === undefined ? {} : { keyword }),
  ...(resolvedKeyword === undefined ? {} : { resolvedKeyword }),
});

const scenario = (
  overrides: Partial<GherkinOrderedScenario> & Pick<GherkinOrderedScenario, 'id' | 'steps'>,
): GherkinOrderedScenario => ({
  path: 'features/orders.feature',
  line: 10,
  name: `Scenario ${overrides.id}`,
  references: [{ kind: 'issue', identifier: 'acme/orders#42' }],
  ...overrides,
});

const compare = (
  previousScenarios: GherkinOrderedScenario[],
  headScenarios: GherkinOrderedScenario[],
  options: {
    previousTargets?: AuthorizedRequirementTraceTarget[];
    headTargets?: AuthorizedRequirementTraceTarget[];
    previousInventoryComplete?: boolean;
    headInventoryComplete?: boolean;
    previousParseComplete?: boolean;
    headParseComplete?: boolean;
  } = {},
) =>
  compareGherkinStepOrderDelta({
    previous: {
      scenarios: previousScenarios,
      authorizedTargets: options.previousTargets ?? [issueTarget('acme/orders#42')],
      inventoryComplete: options.previousInventoryComplete ?? true,
      ...(options.previousParseComplete === undefined
        ? {}
        : { parseComplete: options.previousParseComplete }),
    },
    head: {
      scenarios: headScenarios,
      authorizedTargets: options.headTargets ?? [issueTarget('acme/orders#42')],
      inventoryComplete: options.headInventoryComplete ?? true,
      ...(options.headParseComplete === undefined
        ? {}
        : { parseComplete: options.headParseComplete }),
    },
  });

describe('gherkin step order delta', () => {
  it('detects an action moved before its prerequisite with same outcome and step inventory', () => {
    const prev = scenario({
      id: 'orders:checkout',
      steps: [
        step('step:auth', 11, 'given', 'given'),
        step('step:submit', 12, 'when', 'when'),
        step('step:confirm', 13, 'then', 'then'),
      ],
    });
    const next = scenario({
      id: 'orders:checkout',
      line: 20,
      name: 'Renamed checkout scenario',
      steps: [
        step('step:submit', 21, 'when', 'when'),
        step('step:auth', 22, 'given', 'given'),
        step('step:confirm', 23, 'then', 'then'),
      ],
    });

    const result = compare([prev], [next]);
    expect(result.version).toBe(GHERKIN_STEP_ORDER_DELTA_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
    expect(result.unassessed).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.totalInversions).toBe(1);
    expect(result.inversions).toEqual([
      {
        scenarioId: 'orders:checkout',
        earlierStepId: 'step:auth',
        laterStepId: 'step:submit',
        beforeLines: { earlierStep: 11, laterStep: 12 },
        afterLines: { earlierStep: 22, laterStep: 21 },
        previousLocation: {
          id: 'orders:checkout',
          path: 'features/orders.feature',
          line: 10,
          name: 'Scenario orders:checkout',
        },
        headLocation: {
          id: 'orders:checkout',
          path: 'features/orders.feature',
          line: 20,
          name: 'Renamed checkout scenario',
        },
        affectedRequirements: [
          { kind: 'issue', identifier: 'acme/orders#42', source: 'github-issue' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores pure line shifts and inserted unrelated steps', () => {
    const prev = scenario({
      id: 'orders:refund',
      steps: [
        step('step:load', 11, 'given', 'given'),
        step('step:refund', 12, 'when', 'when'),
        step('step:receipt', 13, 'then', 'then'),
      ],
    });
    const next = scenario({
      id: 'orders:refund',
      line: 40,
      steps: [
        step('step:extra-setup', 41, 'given', 'given'),
        step('step:load', 42, 'given', 'given'),
        step('step:note', 43, 'and', 'given'),
        step('step:refund', 44, 'when', 'when'),
        step('step:receipt', 45, 'then', 'then'),
        step('step:extra-check', 46, 'and', 'then'),
      ],
    });

    const result = compare([prev], [next]);
    expect(result.inversions).toEqual([]);
    expect(result.unassessed).toEqual([]);
    expect(result.totalInversions).toBe(0);
    expect(result.assessedScenarioIds).toEqual(['orders:refund']);
  });

  it('ignores unauthorized requirement references and reports only authorized ones', () => {
    const prev = scenario({
      id: 'orders:cancel',
      references: [
        { kind: 'issue', identifier: 'acme/orders#42' },
        { kind: 'issue', identifier: 'acme/orders#999' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' },
      ],
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const next = scenario({
      id: 'orders:cancel',
      references: [
        { kind: 'issue', identifier: 'acme/orders#42' },
        { kind: 'issue', identifier: 'acme/orders#999' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' },
      ],
      steps: [step('step:b', 11), step('step:a', 12)],
    });

    const result = compare([prev], [next], {
      previousTargets: [issueTarget('acme/orders#42'), projectTarget('acme/roadmap/REQ-7')],
      headTargets: [issueTarget('acme/orders#42'), projectTarget('acme/roadmap/REQ-7')],
    });

    expect(result.inversions).toHaveLength(1);
    expect(result.inversions[0]?.affectedRequirements).toEqual([
      { kind: 'issue', identifier: 'acme/orders#42', source: 'github-issue' },
      { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7', source: 'github-project' },
    ]);
  });

  it('does not report inversions when a scenario has no authorized requirement link in both revisions', () => {
    const prev = scenario({
      id: 'orders:unlinked',
      references: [{ kind: 'issue', identifier: 'acme/orders#999' }],
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const next = scenario({
      id: 'orders:unlinked',
      references: [{ kind: 'issue', identifier: 'acme/orders#999' }],
      steps: [step('step:b', 11), step('step:a', 12)],
    });

    const result = compare([prev], [next], {
      previousTargets: [issueTarget('acme/orders#42')],
      headTargets: [issueTarget('acme/orders#42')],
    });
    expect(result.inversions).toEqual([]);
  });

  it('does not report inversions when authorized target source changes across revisions', () => {
    const prev = scenario({
      id: 'orders:source-change',
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const next = scenario({
      id: 'orders:source-change',
      steps: [step('step:b', 11), step('step:a', 12)],
    });

    const result = compare([prev], [next], {
      previousTargets: [issueTarget('acme/orders#42', 'source-a')],
      headTargets: [issueTarget('acme/orders#42', 'source-b')],
    });
    expect(result.inversions).toEqual([]);
  });

  it('treats ambiguous requirement links as unassessed', () => {
    const prev = scenario({
      id: 'orders:ambig-link',
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const next = scenario({
      id: 'orders:ambig-link',
      steps: [step('step:b', 11), step('step:a', 12)],
    });

    const result = compare([prev], [next], {
      previousTargets: [
        issueTarget('acme/orders#42', 'source-a'),
        issueTarget('acme/orders#42', 'source-b'),
      ],
      headTargets: [
        issueTarget('acme/orders#42', 'source-a'),
        issueTarget('acme/orders#42', 'source-b'),
      ],
    });
    expect(result.inversions).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scenarioId: 'orders:ambig-link',
          reason: 'ambiguous_link',
          stage: 'previous',
          kind: 'issue',
          identifier: 'acme/orders#42',
        }),
        expect.objectContaining({
          scenarioId: 'orders:ambig-link',
          reason: 'ambiguous_link',
          stage: 'head',
          kind: 'issue',
          identifier: 'acme/orders#42',
        }),
      ]),
    );
  });

  it('treats partial step inventories and incomplete parses as unassessed', () => {
    const prevPartial = scenario({
      id: 'orders:partial',
      stepInventoryComplete: false,
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const nextPartial = scenario({
      id: 'orders:partial',
      steps: [step('step:b', 11), step('step:a', 12)],
    });
    const prevIncomplete = scenario({
      id: 'orders:parse',
      parseComplete: false,
      steps: [step('step:a', 31), step('step:b', 32)],
    });
    const nextIncomplete = scenario({
      id: 'orders:parse',
      steps: [step('step:b', 31), step('step:a', 32)],
    });

    const result = compare([prevPartial, prevIncomplete], [nextPartial, nextIncomplete]);
    expect(result.inversions).toEqual([]);
    expect(result.assessedScenarioIds).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scenarioId: 'orders:partial',
          reason: 'partial_step_inventory',
          stage: 'previous',
        }),
        expect.objectContaining({
          scenarioId: 'orders:parse',
          reason: 'incomplete_parse',
          stage: 'previous',
        }),
      ]),
    );
  });

  it('treats incomplete requirement inventory as unassessed for unknown references', () => {
    const prev = scenario({
      id: 'orders:inv',
      references: [{ kind: 'issue', identifier: 'acme/orders#77' }],
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const next = scenario({
      id: 'orders:inv',
      references: [{ kind: 'issue', identifier: 'acme/orders#77' }],
      steps: [step('step:b', 11), step('step:a', 12)],
    });

    const result = compare([prev], [next], {
      previousTargets: [],
      headTargets: [],
      previousInventoryComplete: false,
      headInventoryComplete: false,
    });
    expect(result.inversions).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scenarioId: 'orders:inv',
          reason: 'incomplete_inventory',
          stage: 'previous',
          kind: 'issue',
          identifier: 'acme/orders#77',
        }),
        expect.objectContaining({
          scenarioId: 'orders:inv',
          reason: 'incomplete_inventory',
          stage: 'head',
          kind: 'issue',
          identifier: 'acme/orders#77',
        }),
      ]),
    );
  });

  it.each(['previous', 'head', 'both'] as const)(
    'does not assess a resolved reference with an incomplete %s inventory',
    (stage) => {
      const prev = scenario({ id: 'orders:resolved', steps: [step('a', 11), step('b', 12)] });
      const next = scenario({ id: 'orders:resolved', steps: [step('b', 11), step('a', 12)] });
      const result = compare([prev], [next], {
        previousInventoryComplete: stage === 'head',
        headInventoryComplete: stage === 'previous',
      });
      expect(result.assessedScenarioIds).toEqual([]);
      expect(result.inversions).toEqual([]);
      const expectedStages = stage === 'both' ? ['previous', 'head'] : [stage];
      expect(result.unassessed).toHaveLength(expectedStages.length);
      for (const expectedStage of expectedStages) {
        expect(result.unassessed).toContainEqual(
          expect.objectContaining({
            scenarioId: 'orders:resolved',
            reason: 'incomplete_inventory',
            stage: expectedStage,
            kind: 'issue',
            identifier: 'acme/orders#42',
          }),
        );
      }
    },
  );

  it.each(['previous', 'head', 'both'] as const)(
    'does not assess mixed known and unknown references with an incomplete %s inventory',
    (stage) => {
      const references = [
        { kind: 'issue' as const, identifier: 'acme/orders#42' },
        { kind: 'issue' as const, identifier: 'acme/orders#999' },
      ];
      const prev = scenario({
        id: 'orders:mixed',
        references,
        steps: [step('a', 11), step('b', 12)],
      });
      const next = scenario({
        id: 'orders:mixed',
        references,
        steps: [step('b', 11), step('a', 12)],
      });
      const unaffectedPrev = scenario({
        id: 'orders:known',
        line: 20,
        references: [],
        steps: [step('a', 21), step('b', 22)],
      });
      const unaffectedHead = scenario({
        id: 'orders:known',
        line: 20,
        references: [],
        steps: [step('b', 21), step('a', 22)],
      });
      const result = compare([prev, unaffectedPrev], [next, unaffectedHead], {
        previousInventoryComplete: stage === 'head',
        headInventoryComplete: stage === 'previous',
      });
      expect(result.assessedScenarioIds).toEqual(['orders:known']);
      expect(result.inversions).toEqual([]);
      const expectedStages = stage === 'both' ? ['previous', 'head'] : [stage];
      expect(result.unassessed).toHaveLength(expectedStages.length * 2);
      for (const expectedStage of expectedStages) {
        expect(result.unassessed).toContainEqual(
          expect.objectContaining({
            scenarioId: 'orders:mixed',
            reason: 'incomplete_inventory',
            stage: expectedStage,
            kind: 'issue',
            identifier: 'acme/orders#999',
          }),
        );
      }
    },
  );

  it('treats duplicate scenario IDs and duplicate step IDs as unassessed', () => {
    const dupScenarioA = scenario({
      id: 'orders:dup-scenario',
      line: 10,
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const dupScenarioB = scenario({
      id: 'orders:dup-scenario',
      line: 20,
      steps: [step('step:a', 21), step('step:b', 22)],
    });
    const headDupScenario = scenario({
      id: 'orders:dup-scenario',
      line: 30,
      steps: [step('step:b', 31), step('step:a', 32)],
    });

    const prevDupStep = scenario({
      id: 'orders:dup-step',
      line: 40,
      steps: [step('step:same', 41), step('step:same', 42), step('step:other', 43)],
    });
    const nextDupStep = scenario({
      id: 'orders:dup-step',
      line: 40,
      steps: [step('step:other', 41), step('step:same', 42)],
    });

    const result = compare(
      [dupScenarioA, dupScenarioB, prevDupStep],
      [headDupScenario, nextDupStep],
    );
    expect(result.inversions).toEqual([]);
    expect(result.assessedScenarioIds).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scenarioId: 'orders:dup-scenario',
          reason: 'ambiguous_scenario_match',
          stage: 'previous',
        }),
        expect.objectContaining({
          scenarioId: 'orders:dup-step',
          reason: 'ambiguous_step_match',
          stage: 'previous',
          stepId: 'step:same',
        }),
      ]),
    );
  });

  it('treats duplicate scenario locations with different IDs as ambiguous', () => {
    const prevA = scenario({
      id: 'orders:one',
      line: 10,
      name: 'Shared title',
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const prevB = scenario({
      id: 'orders:two',
      line: 10,
      name: 'Shared title',
      steps: [step('step:a', 11), step('step:b', 12)],
    });
    const nextA = scenario({
      id: 'orders:one',
      line: 20,
      name: 'One',
      steps: [step('step:b', 21), step('step:a', 22)],
    });
    const nextB = scenario({
      id: 'orders:two',
      line: 30,
      name: 'Two',
      steps: [step('step:b', 31), step('step:a', 32)],
    });

    const result = compare([prevA, prevB], [nextA, nextB]);
    expect(result.inversions).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scenarioId: 'orders:one',
          reason: 'ambiguous_scenario_match',
          stage: 'previous',
        }),
        expect.objectContaining({
          scenarioId: 'orders:two',
          reason: 'ambiguous_scenario_match',
          stage: 'previous',
        }),
      ]),
    );
  });

  it('returns identical deterministic output for reordered input arrays and steps', () => {
    const s1Prev = scenario({
      id: 'orders:alpha',
      line: 10,
      references: [
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
        { kind: 'issue', identifier: 'acme/orders#42' },
        { kind: 'issue', identifier: 'acme/orders#42' },
      ],
      steps: [step('step:a', 11), step('step:b', 12), step('step:c', 13)],
    });
    const s2Prev = scenario({
      id: 'orders:beta',
      line: 20,
      references: [{ kind: 'issue', identifier: 'acme/orders#42' }],
      steps: [step('step:x', 21), step('step:y', 22)],
    });
    const s1Next = scenario({
      id: 'orders:alpha',
      line: 10,
      references: [
        { kind: 'issue', identifier: 'acme/orders#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
      ],
      steps: [step('step:c', 11), step('step:a', 12), step('step:b', 13)],
    });
    const s2Next = scenario({
      id: 'orders:beta',
      line: 20,
      references: [{ kind: 'issue', identifier: 'acme/orders#42' }],
      steps: [step('step:y', 21), step('step:x', 22)],
    });

    const targetsA = [issueTarget('acme/orders#42'), projectTarget('acme/roadmap/REQ-2')];
    const targetsB = [
      projectTarget('acme/roadmap/REQ-2'),
      issueTarget('acme/orders#42'),
      issueTarget('acme/orders#42'),
    ];

    const first = compare([s1Prev, s2Prev], [s1Next, s2Next], {
      previousTargets: targetsA,
      headTargets: targetsA,
    });
    const reordered = compare(
      [
        s2Prev,
        {
          ...s1Prev,
          steps: [...s1Prev.steps].reverse(),
          references: [...s1Prev.references].reverse(),
        },
      ],
      [
        { ...s2Next, steps: [...s2Next.steps].reverse() },
        { ...s1Next, steps: [...s1Next.steps].reverse() },
      ],
      { previousTargets: targetsB, headTargets: targetsB },
    );

    expect(reordered).toEqual(first);
  });

  it('rejects inputs that exceed configured size limits and invalid primary keyword overrides', () => {
    const tooManySteps = Array.from(
      { length: GHERKIN_STEP_ORDER_DELTA_LIMITS.maxStepsPerScenario + 1 },
      (_, index) => step(`step:${index}`, index + 1),
    );
    expect(() => compare([scenario({ id: 'orders:big', steps: tooManySteps })], [])).toThrow(
      'Invalid gherkin step order delta input',
    );

    const tooManyScenarios = Array.from(
      { length: GHERKIN_STEP_ORDER_DELTA_LIMITS.maxScenarios + 1 },
      (_, index) => scenario({ id: `orders:${index}`, line: index + 1, steps: [] }),
    );
    expect(() => compare(tooManyScenarios, [])).toThrow('Invalid gherkin step order delta input');

    const tooManyTargets = Array.from(
      { length: GHERKIN_STEP_ORDER_DELTA_LIMITS.maxTargets + 1 },
      (_, index) => issueTarget(`acme/orders#${index + 1}`),
    );
    expect(() => compare([], [], { previousTargets: tooManyTargets })).toThrow(
      'Invalid gherkin step order delta input',
    );

    expect(() =>
      compare(
        [
          scenario({
            id: 'orders:bad-kw',
            steps: [step('step:a', 11, 'given', 'then')],
          }),
        ],
        [],
      ),
    ).toThrow('Invalid gherkin step order delta input');
  });

  it('bounds output inversions deterministically when pairwise inversions exceed the output limit', () => {
    const count = 60;
    const prev = scenario({
      id: 'orders:reversed',
      steps: Array.from({ length: count }, (_, index) =>
        step(`step:${String(index).padStart(3, '0')}`, index + 1),
      ),
    });
    const next = scenario({
      id: 'orders:reversed',
      steps: Array.from({ length: count }, (_, index) =>
        step(`step:${String(count - 1 - index).padStart(3, '0')}`, index + 1),
      ),
    });

    const result = compare([prev], [next]);
    const expectedTotal = (count * (count - 1)) / 2;
    expect(expectedTotal).toBeGreaterThan(GHERKIN_STEP_ORDER_DELTA_LIMITS.maxOutputInversions);
    expect(result.truncated).toBe(true);
    expect(result.totalInversions).toBe(expectedTotal);
    expect(result.inversions).toHaveLength(GHERKIN_STEP_ORDER_DELTA_LIMITS.maxOutputInversions);
    expect(result.inversions[0]?.earlierStepId).toBe('step:000');
    expect(result.inversions[0]?.laterStepId).toBe('step:001');
  });
});
