import { describe, expect, it } from 'vitest';
import { detectGherkinBackgroundInheritanceLoss } from '../src/gherkin-background-inheritance-loss.js';
import type { RequirementTraceReference } from '../src/requirement-trace-links.js';

const refA = { kind: 'issue' as const, identifier: 'acme/shop#41' };
const refB = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-9' };
const targetA = { ...refA, source: 'issue-link' };
const targetB = { ...refB, source: 'project-field' };
const step = (id: string, line: number) => ({ id, line });
const scenario = (
  id: string,
  line: number,
  name: string,
  ruleId: string,
  references: readonly RequirementTraceReference[] = [refA],
) => ({
  id,
  line,
  name,
  ruleId,
  references,
});
const snapshot = (
  scenarioRows: ReturnType<typeof scenario>[],
  ruleSteps: Record<string, ReturnType<typeof step>[]>,
  featureSteps: ReturnType<typeof step>[] = [],
) => ({
  path: 'features/orders.feature',
  featureBackgroundSteps: featureSteps,
  rules: Object.entries(ruleSteps).map(([id, backgroundSteps]) => ({ id, backgroundSteps })),
  scenarios: scenarioRows,
});
const moved = (
  before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot>,
  complete = true,
) =>
  detectGherkinBackgroundInheritanceLoss({
    before: { features: [before], complete },
    after: { features: [after], complete },
    correspondenceComplete: true,
    linkedTargets: [targetA, targetB],
  });

describe('Gherkin background inheritance loss', () => {
  it('treats equivalent effective setup after a rule move as unchanged', () => {
    const result = moved(
      snapshot([scenario('stable-order', 18, 'order', 'legacy', [refA])], {
        legacy: [step('auth', 12)],
      }),
      snapshot([scenario('stable-order', 28, 'order', 'current', [refA])], {
        current: [step('auth', 22)],
      }),
    );
    expect(result.status).toBe('complete');
    expect(result.losses).toEqual([]);
    expect(result.comparisons).toEqual([
      expect.objectContaining({ beforeSetup: ['auth'], afterSetup: ['auth'], changed: false }),
    ]);
  });

  it('reports a setup identity lost when moving rules and correlates authorized links', () => {
    const result = moved(
      snapshot([scenario('stable-order', 18, 'order', 'legacy', [refA])], {
        legacy: [step('auth', 12), step('account-ready', 13)],
      }),
      snapshot([scenario('stable-order', 28, 'order', 'current', [refA])], {
        current: [step('auth', 22)],
      }),
    );
    expect(result.losses).toEqual([
      expect.objectContaining({
        scenarioId: 'stable-order',
        before: expect.objectContaining({ line: 18, ruleId: 'legacy' }),
        after: expect.objectContaining({ line: 28, ruleId: 'current' }),
        lostSteps: [{ id: 'account-ready', line: 13 }],
      }),
    ]);
    expect(result.correlation.resolved).toEqual([
      expect.objectContaining({
        identifier: 'acme/shop#41',
        line: 28,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('step body');
  });

  it('does not report a rule step loss when the same identity remains in the feature background', () => {
    const result = moved(
      snapshot([scenario('stable-order', 18, 'order', 'legacy')], { legacy: [step('auth', 12)] }),
      snapshot([scenario('stable-order', 28, 'order', 'current')], { current: [] }, [
        step('auth', 3),
      ]),
    );
    expect(result.losses).toEqual([]);
  });

  it('uses stable correspondence rather than same-named scenarios to keep requirement links attached', () => {
    const result = moved(
      snapshot(
        [
          scenario('scenario-one', 18, 'same title', 'legacy', [refA]),
          scenario('scenario-two', 19, 'same title', 'legacy', [refB]),
        ],
        { legacy: [step('account-ready', 12)] },
      ),
      snapshot(
        [
          scenario('scenario-two', 29, 'same title', 'current', [refB]),
          scenario('scenario-one', 28, 'same title', 'current', [refA]),
        ],
        { current: [] },
      ),
    );
    expect(result.comparisons.map((row) => row.scenarioId)).toEqual([
      'scenario-one',
      'scenario-two',
    ]);
    expect(result.losses.map((loss) => [loss.scenarioId, loss.after.line])).toEqual([
      ['scenario-one', 28],
      ['scenario-two', 29],
    ]);
    expect(result.correlation.resolved.map((link) => [link.line, link.identifier])).toEqual([
      [28, 'acme/shop#41'],
      [29, 'acme/roadmap/REQ-9'],
    ]);
  });

  it('preserves repeated setup multiplicity when comparing effective ordered setup', () => {
    const result = moved(
      snapshot([scenario('stable-order', 18, 'order', 'legacy')], {
        legacy: [step('retry', 12), step('retry', 13)],
      }),
      snapshot([scenario('stable-order', 28, 'order', 'current')], {
        current: [step('retry', 22)],
      }),
    );
    expect(result.losses[0]?.lostSteps).toEqual([{ id: 'retry', line: 13 }]);
  });

  it('returns inconclusive when either parsed snapshot is incomplete', () => {
    const result = moved(
      snapshot([scenario('stable-order', 18, 'order', 'legacy')], {
        legacy: [step('account-ready', 12)],
      }),
      snapshot([scenario('stable-order', 28, 'order', 'current')], { current: [] }),
      false,
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      losses: [],
      reason: 'incomplete_parse',
    });
  });

  it('keeps missing parser-supplied Rule membership inconclusive', () => {
    const before = snapshot([scenario('stable-order', 18, 'order', 'legacy')], {
      legacy: [step('setup', 12)],
    });
    const after = snapshot([scenario('stable-order', 28, 'order', 'current')], { current: [] });
    const result = detectGherkinBackgroundInheritanceLoss({
      before: { features: [before], complete: false },
      after: {
        features: [
          {
            ...after,
            scenarios: [{ id: 'stable-order', line: 28, name: 'order', references: [refA] }],
          },
        ],
        complete: false,
      },
      correspondenceComplete: true,
      linkedTargets: [targetA],
    });
    expect(result).toMatchObject({ status: 'inconclusive', losses: [] });
  });

  it('rejects malformed or oversized correspondence data', () => {
    const before = snapshot([scenario('stable-order', 18, 'order', 'legacy')], {
      legacy: [step('setup', 12)],
    });
    const after = snapshot([scenario('stable-order', 28, 'order', 'current')], { current: [] });
    expect(() =>
      moved({ ...before, scenarios: [scenario('stable-order', 18, 'order', 'missing')] }, after),
    ).toThrow();
    expect(() =>
      moved({ ...before, scenarios: [scenario('stable-order', 0, 'order', 'legacy')] }, after),
    ).toThrow();
    expect(() =>
      detectGherkinBackgroundInheritanceLoss({
        before: { features: Array(10001).fill(before), complete: true },
        after: { features: [after], complete: true },
        correspondenceComplete: true,
        linkedTargets: [targetA],
      }),
    ).toThrow();
  });
});
