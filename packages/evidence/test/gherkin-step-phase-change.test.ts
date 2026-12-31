import { describe, expect, it } from 'vitest';
import {
  compareGherkinStepPhaseChange,
  GHERKIN_STEP_PHASE_CHANGE_LIMITS as limits,
  type GherkinPhaseScenario,
  type GherkinPhaseStep,
  type GherkinStepPhaseRevisionInput,
} from '../src/gherkin-step-phase-change.js';

const issue = { kind: 'issue', identifier: 'acme/orders#42', source: 'tracker' } as const;
const project = { kind: 'project_requirement', identifier: 'acme/plan/REQ-7' } as const;
const step = (id: string, line: number, keyword: GherkinPhaseStep['keyword']) => ({
  id,
  line,
  keyword,
  text: 'unchanged step body',
});
const scenario = (
  steps: readonly GherkinPhaseStep[],
  overrides: Partial<GherkinPhaseScenario> = {},
): GherkinPhaseScenario => ({
  id: 'checkout',
  path: 'features/orders.feature',
  line: 10,
  name: 'Checkout',
  references: [issue],
  steps,
  ...overrides,
});
const revision = (
  scenarios: readonly GherkinPhaseScenario[],
  overrides: Partial<GherkinStepPhaseRevisionInput> = {},
): GherkinStepPhaseRevisionInput => ({
  scenarios,
  authorizedTargets: [issue, project],
  inventoryComplete: true,
  ...overrides,
});
const before = scenario([step('receipt', 11, 'then')]);
const after = scenario([step('receipt', 11, 'when')]);
const compare = (previous = revision([before]), head = revision([after])) =>
  compareGherkinStepPhaseChange({ previous, head });

describe('Gherkin step phase changes', () => {
  it('attributes each lost assertion to the edited keyword until the next explicit step', () => {
    const chain = (keyword: 'then' | 'when') =>
      scenario(
        [
          step('receipt', 11, keyword),
          step('email', 12, 'and'),
          step('tax', 13, 'but'),
          step('refund', 14, 'then'),
          step('credit', 15, 'and'),
        ],
        { references: [project, issue, issue, { kind: 'issue', identifier: 'other/orders#42' }] },
      );
    const target = { ...issue, body: 'extra target content' };
    const result = compare(
      revision([chain('then')], { authorizedTargets: [project, target, issue] }),
      revision([chain('when')]),
    );
    expect(result).toMatchObject({
      version: '1.0.0',
      evidenceLevel: 'model_inferred',
      representsTestExecution: false,
      assessedScenarioIds: ['checkout'],
      unassessed: [],
      totalChanges: 3,
      totalUnassessed: 0,
      truncated: false,
    });
    expect(result.changes.map((c) => c.stepId)).toEqual(['email', 'receipt', 'tax']);
    for (const change of result.changes) {
      expect(change.assertionLost).toBe(true);
      expect(change.affectedRequirements).toEqual([issue, project]);
      expect(change.evidenceLevel).toBe('model_inferred');
      expect(change.previous.source).toEqual({ stepId: 'receipt', line: 11, keyword: 'then' });
      expect(change.head.source).toEqual({ stepId: 'receipt', line: 11, keyword: 'when' });
    }
    expect(result.changes[0]).toMatchObject({
      scenarioId: 'checkout',
      previous: { line: 12, keyword: 'and', phase: 'then' },
      head: { line: 12, keyword: 'and', phase: 'when' },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /unchanged step body|extra target content|other\/orders/,
    );
  });

  it('resolves each full revision before matching, including inserted and removed phase sources', () => {
    const previous = scenario([
      step('old', 11, 'given'),
      step('item', 12, 'but'),
      step('gone', 13, 'then'),
    ]);
    const head = scenario(
      [step('item', 33, 'and'), step('new', 31, 'when'), step('added', 34, 'then')],
      { path: 'features/cart.feature', name: 'New title', line: 30 },
    );
    const result = compare(revision([previous]), revision([head]));
    expect(result.changes).toMatchObject([
      {
        stepId: 'item',
        assertionLost: false,
        previousLocation: { id: 'checkout', path: previous.path, name: previous.name, line: 10 },
        headLocation: { id: 'checkout', path: head.path, name: head.name, line: 30 },
        previous: { line: 12, keyword: 'but', phase: 'given', source: { stepId: 'old', line: 11 } },
        head: { line: 33, keyword: 'and', phase: 'when', source: { stepId: 'new', line: 31 } },
      },
    ]);
  });

  it('recomputes inheritance after a move and excludes only the retargeted requirement', () => {
    const moved = (line: number) =>
      scenario(
        [
          step('setup', 11, 'given'),
          step('check', 13, 'then'),
          { ...step('detail', line, 'and'), resolvedKeyword: 'then' },
        ],
        { references: [issue, project] },
      );
    const result = compare(
      revision([moved(14)]),
      revision([moved(12)], { authorizedTargets: [{ ...issue, source: 'other' }, project] }),
    );
    expect(result.changes).toMatchObject([
      {
        stepId: 'detail',
        previous: { phase: 'then', source: { stepId: 'check' } },
        head: { phase: 'given', source: { stepId: 'setup' } },
        assertionLost: true,
        affectedRequirements: [project],
      },
    ]);
  });

  it('ignores edits that preserve phase and never matches a replacement by text or line', () => {
    const previous = scenario([
      step('a', 11, 'then'),
      step('b', 12, 'and'),
      step('c', 13, 'but'),
      step('d', 14, 'when'),
    ]);
    const head = scenario([
      step('a', 21, 'then'),
      step('b', 22, 'but'),
      step('c', 23, 'then'),
      step('e', 24, 'then'),
    ]);
    expect(compare(revision([previous]), revision([head])).changes).toEqual([]);
    expect(
      compare(revision([before]), revision([{ ...after, id: 'replacement' }])).changes,
    ).toEqual([]);
    expect(
      compare(revision([before]), revision([scenario([step('other', 11, 'when')])])).changes,
    ).toEqual([]);
  });

  it('isolates same-named outlines with reused step IDs and no initial explicit keyword', () => {
    const first = { ...before, id: 'outline-a' };
    const second = scenario([step('receipt', 31, 'and'), step('reset', 32, 'when')], {
      id: 'outline-b',
      line: 30,
      references: [project],
    });
    const result = compare(
      revision([first, second]),
      revision([
        { ...second, steps: [step('receipt', 31, 'given'), step('reset', 32, 'then')] },
        { ...after, id: first.id },
      ]),
    );
    expect(result.unassessed).toMatchObject([
      {
        stage: 'previous',
        scenarioId: second.id,
        stepId: 'receipt',
        reason: 'unresolved_step_keyword',
      },
    ]);
    expect(result.changes).toMatchObject([
      {
        scenarioId: first.id,
        stepId: 'receipt',
        affectedRequirements: [issue],
        assertionLost: true,
      },
      {
        scenarioId: second.id,
        stepId: 'reset',
        affectedRequirements: [project],
        assertionLost: false,
      },
    ]);
  });

  it('leaves stars and followers without a known phase unassessed, then resumes at a reset', () => {
    const previous = scenario([
      step('a', 11, 'then'),
      step('b', 12, 'and'),
      step('c', 13, 'but'),
      step('d', 14, 'and'),
    ]);
    const head = scenario([
      step('a', 11, 'then'),
      step('b', 12, 'star'),
      step('c', 13, 'but'),
      step('d', 14, 'given'),
    ]);
    const result = compare(revision([previous]), revision([head]));
    expect(result.unassessed).toMatchObject([
      { stage: 'head', stepId: 'b', line: 12, keyword: 'star', reason: 'unresolved_step_keyword' },
      { stage: 'head', stepId: 'c', line: 13, keyword: 'but', reason: 'unresolved_step_keyword' },
    ]);
    expect(result.changes).toMatchObject([
      { stepId: 'd', assertionLost: true, head: { phase: 'given' } },
    ]);
  });

  it('only includes the same authorized kind, scoped identifier and source in both revisions', () => {
    for (const authorizedTargets of [
      [],
      [{ ...issue, source: 'different' }],
      [{ ...issue, identifier: 'other/orders#42' }],
      [{ ...issue, kind: project.kind }],
    ]) {
      expect(compare(revision([before], { authorizedTargets })).changes).toEqual([]);
      expect(compare(undefined, revision([after], { authorizedTargets })).changes).toEqual([]);
    }
    expect(compare(undefined, revision([{ ...after, references: [project] }])).changes).toEqual([]);
    const ambiguous = revision([{ ...after, references: [issue, project] }], {
      authorizedTargets: [issue, { ...issue, source: 'other' }, project],
    });
    expect(
      compare(revision([{ ...before, references: [issue, project] }]), ambiguous),
    ).toMatchObject({
      changes: [],
      assessedScenarioIds: [],
      unassessed: [
        { stage: 'head', reason: 'ambiguous_link', kind: issue.kind, identifier: issue.identifier },
      ],
    });
  });

  it.each(['previous', 'head'] as const)('withholds findings on incomplete %s input', (stage) => {
    const base = stage === 'previous' ? before : after;
    for (const [reason, input] of [
      ['incomplete_inventory', revision([base], { inventoryComplete: false })],
      ['incomplete_parse', revision([base], { parseComplete: false })],
      ['incomplete_parse', revision([{ ...base, parseComplete: false }])],
      ['partial_step_inventory', revision([{ ...base, stepInventoryComplete: false }])],
    ] as const) {
      const result = stage === 'previous' ? compare(input) : compare(undefined, input);
      expect(result).toMatchObject({
        changes: [],
        assessedScenarioIds: [],
        unassessed: [{ stage, reason, scenarioId: base.id }],
      });
    }
  });

  it('isolates duplicate scenario IDs, locations, step IDs and tied step lines', () => {
    for (const [scenarios, reason] of [
      [[before, { ...before, line: 20 }], 'ambiguous_scenario_match'],
      [[before, { ...before, id: 'other' }], 'ambiguous_scenario_match'],
      [
        [{ ...before, steps: [...before.steps, step('receipt', 12, 'given')] }],
        'ambiguous_step_match',
      ],
      [[{ ...before, steps: [...before.steps, step('other', 11, 'and')] }], 'ambiguous_step_match'],
    ] as const) {
      const result = compare(
        revision([...scenarios, { ...before, id: 'ok', line: 40 }]),
        revision([after, { ...after, id: 'ok', line: 40 }]),
      );
      expect(result.assessedScenarioIds).toEqual(['ok']);
      expect(result.changes).toMatchObject([{ scenarioId: 'ok' }]);
      expect(result.unassessed).toContainEqual(
        expect.objectContaining({ scenarioId: before.id, stage: 'previous', reason }),
      );
    }
  });

  it('rejects malformed metadata, links and unsafe locations even on unmatched scenarios', () => {
    for (const invalid of [
      { ...after, path: '../bad.feature' },
      { ...after, line: 0 },
      { ...after, id: '' },
      { ...after, references: [{ kind: 'issue', identifier: '#42' }] },
      ...[
        { id: '', line: 11, keyword: 'then' },
        { id: 'a', line: 1.1, keyword: 'and' },
        { id: 'a', line: 11, keyword: 'maybe' },
        { ...step('a', 11, 'then'), resolvedKeyword: 'when' },
      ].map((value) => ({ ...after, steps: [value] })),
    ]) {
      expect(() => compare(revision([]), revision([invalid as GherkinPhaseScenario]))).toThrow(
        'Invalid gherkin step phase change input',
      );
    }
  });

  it('enforces per-revision input limits', () => {
    const steps = Array.from({ length: 500 }, (_, i) => step(String(i), i + 11, 'then'));
    for (const input of [
      revision(Array(1001).fill(before)),
      revision([], { authorizedTargets: Array(1001).fill(issue) }),
      revision([scenario([...steps, step('extra', 511, 'and')])]),
      revision([...Array(20).fill(scenario(steps)), before]),
      revision([{ ...before, references: Array(10001).fill(issue) }]),
    ]) {
      expect(() => compare(input)).toThrow('Invalid gherkin step phase change input');
    }
  });

  it('sorts and caps both lists deterministically without mutating the inputs', () => {
    const many = (keyword: 'when' | 'then') =>
      Array.from({ length: 5 }, (_, i) =>
        scenario(
          Object.freeze(
            Array.from({ length: 500 }, (_, j) =>
              step(String(j), j + 11, j % 2 ? keyword : 'star'),
            ),
          ),
          { id: String(i), name: String(i), references: [project, issue] },
        ),
      );
    const previous = many('then');
    const head = many('when');
    const result = compare(revision(previous), revision(head));
    expect(result.totalChanges).toBe(1250);
    expect(result.totalUnassessed).toBe(2500);
    expect(result.truncated).toBe(true);
    expect(result.changes).toHaveLength(limits.maxOutputChanges);
    expect(result.unassessed).toHaveLength(limits.maxOutputUnassessed);
    const reverse = (scenarios: GherkinPhaseScenario[]) =>
      revision(
        scenarios.toReversed().map((s) => ({
          ...s,
          steps: s.steps.toReversed(),
          references: s.references.toReversed(),
        })),
        { authorizedTargets: [project, issue] },
      );
    expect(compare(reverse(previous), reverse(head))).toEqual(result);
  });
});
