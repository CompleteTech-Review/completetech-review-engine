import { describe, expect, it } from 'vitest';
import {
  compareGherkinOutlineStepCoverage,
  GHERKIN_OUTLINE_STEP_COVERAGE_VERSION,
  type GherkinOutlineCoverageRevisionInput,
  type GherkinOutlineCoverageScenario,
  type GherkinOutlineStep,
} from '../src/gherkin-outline-step-coverage.js';

const reference = { kind: 'issue' as const, identifier: 'acme/orders#42' };
const target = { ...reference, source: 'github-issue' };
const step = (
  line: number,
  keyword: GherkinOutlineStep['keyword'],
  resolvedKeyword: GherkinOutlineStep['resolvedKeyword'] = keyword === 'given' ||
  keyword === 'when' ||
  keyword === 'then'
    ? keyword
    : 'unknown',
): GherkinOutlineStep => ({ line, keyword, resolvedKeyword });
const outline = (
  overrides: Partial<GherkinOutlineCoverageScenario> &
    Pick<GherkinOutlineCoverageScenario, 'id' | 'steps'>,
): GherkinOutlineCoverageScenario => ({
  path: 'features/orders.feature',
  line: 10,
  name: 'Process an order',
  references: [reference],
  ...overrides,
});
const revision = (
  scenarios: GherkinOutlineCoverageScenario[],
  overrides: Partial<GherkinOutlineCoverageRevisionInput> = {},
): GherkinOutlineCoverageRevisionInput => ({
  scenarios,
  authorizedTargets: [target],
  inventoryComplete: true,
  parseComplete: true,
  dialectKnown: true,
  ...overrides,
});
const compare = (
  previous: GherkinOutlineCoverageScenario[],
  head: GherkinOutlineCoverageScenario[],
  options: {
    previous?: Partial<GherkinOutlineCoverageRevisionInput>;
    head?: Partial<GherkinOutlineCoverageRevisionInput>;
  } = {},
) =>
  compareGherkinOutlineStepCoverage({
    previous: revision(previous, options.previous),
    head: revision(head, options.head),
  });

describe('gherkin outline step coverage', () => {
  it('reports the loss of the last When among multiple actions and preserves moved source locations', () => {
    const previous = outline({
      id: 'orders:checkout',
      steps: [step(11, 'given'), step(12, 'when'), step(13, 'when'), step(14, 'then')],
    });
    const head = outline({
      id: 'orders:checkout',
      line: 40,
      name: 'Customer processes an order',
      steps: [step(41, 'given'), step(42, 'then')],
    });
    const result = compare([previous], [head]);

    expect(result.version).toBe(GHERKIN_OUTLINE_STEP_COVERAGE_VERSION);
    expect(result.losses).toEqual([
      expect.objectContaining({
        scenarioId: 'orders:checkout',
        kind: 'issue',
        identifier: 'acme/orders#42',
        source: 'github-issue',
        reason: 'all-when-steps-lost',
        previousActionStepCount: 2,
        headActionStepCount: 0,
        previousLocation: {
          id: 'orders:checkout',
          path: 'features/orders.feature',
          line: 10,
          name: 'Process an order',
        },
        headLocation: {
          id: 'orders:checkout',
          path: 'features/orders.feature',
          line: 40,
          name: 'Customer processes an order',
        },
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('example value');
    expect(result.representsTestExecution).toBe(false);
  });

  it('uses resolved inherited And and But kinds and ignores a surviving Then', () => {
    const previous = outline({
      id: 'orders:refund',
      steps: [step(11, 'when'), step(12, 'and', 'when'), step(13, 'but', 'when'), step(14, 'then')],
    });
    const stillHasAction = outline({
      id: 'orders:refund',
      steps: [step(11, 'when'), step(12, 'but', 'when'), step(13, 'then')],
    });
    const lostAllActions = outline({
      id: 'orders:refund',
      steps: [step(11, 'given'), step(12, 'then')],
    });

    expect(compare([previous], [stillHasAction]).losses).toEqual([]);
    expect(compare([previous], [stillHasAction]).retainedWithAction[0]).toMatchObject({
      previousActionStepCount: 3,
      headActionStepCount: 2,
    });
    expect(compare([previous], [lostAllActions]).losses).toHaveLength(1);
  });

  it('does not report an outline that had no When before the change', () => {
    const noWhen = outline({
      id: 'orders:read-only',
      steps: [step(11, 'given'), step(12, 'then')],
    });
    const noSteps = outline({ id: 'orders:read-only', steps: [] });
    expect(compare([noWhen], [noSteps]).losses).toEqual([]);
  });

  it('tracks stable IDs across line moves and separates duplicate titles by identity', () => {
    const first = outline({ id: 'orders:first', line: 10, steps: [step(11, 'when')] });
    const second = outline({ id: 'orders:second', line: 20, steps: [step(21, 'when')] });
    const movedFirst = outline({ id: 'orders:first', line: 50, steps: [] });
    const retainedSecond = outline({ id: 'orders:second', line: 60, steps: [step(61, 'when')] });
    const result = compare([first, second], [movedFirst, retainedSecond]);

    expect(result.losses).toEqual([expect.objectContaining({ scenarioId: 'orders:first' })]);
    expect(result.retainedWithAction).toEqual([
      expect.objectContaining({ scenarioId: 'orders:second' }),
    ]);
    expect(() => compare([first, { ...first, line: 30 }], [movedFirst])).toThrow(
      'Invalid gherkin outline step coverage input',
    );
  });

  it('keeps unknown keyword classification and ambiguous links inconclusive', () => {
    const previous = outline({ id: 'orders:unknown', steps: [step(11, 'when')] });
    const unknown = outline({ id: 'orders:unknown', steps: [step(12, 'and', 'unknown')] });
    const unknownResult = compare([previous], [unknown]);
    expect(unknownResult.losses).toEqual([]);
    expect(unknownResult.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'unresolved_step_keyword', stage: 'head' }),
      ]),
    );

    const ambiguous = compare([previous], [outline({ ...previous, steps: [] })], {
      previous: { authorizedTargets: [target, { ...target, source: 'project-field' }] },
      head: { authorizedTargets: [target, { ...target, source: 'project-field' }] },
    });
    expect(ambiguous.losses).toEqual([]);
    expect(ambiguous.inconclusive).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'ambiguous_link' })]),
    );
  });

  it('does not infer loss from an incomplete linked-target inventory', () => {
    const previous = outline({ id: 'orders:inventory', steps: [step(11, 'when')] });
    const head = outline({ id: 'orders:inventory', steps: [] });
    const result = compare([previous], [head], {
      head: { authorizedTargets: [], inventoryComplete: false },
    });
    expect(result.losses).toEqual([]);
    expect(result.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'incomplete_inventory', stage: 'head' }),
      ]),
    );
  });

  it.each([
    ['previous', { previous: { inventoryComplete: false } }],
    ['head', { head: { inventoryComplete: false } }],
    ['both', { previous: { inventoryComplete: false }, head: { inventoryComplete: false } }],
  ] as const)('keeps present links inconclusive with incomplete %s inventory', (which, options) => {
    const previous = outline({ id: 'orders:inventory', steps: [step(11, 'when')] });
    const head = outline({ id: 'orders:inventory', steps: [step(12, 'then')] });
    const result = compare([previous], [head], options);

    expect(result.losses).toEqual([]);
    const stages = which === 'both' ? ['head', 'previous'] : [which];
    expect(result.inconclusive).toEqual(
      stages.map((stage) => ({
        scenarioId: 'orders:inventory',
        kind: reference.kind,
        identifier: reference.identifier,
        reason: 'incomplete_inventory',
        stage,
        location: expect.objectContaining({ id: 'orders:inventory' }),
      })),
    );
    expect(compare([previous], [previous], options).retainedWithAction).toEqual([]);
  });
});
