import { describe, expect, it } from 'vitest';
import { traceGherkinBackgroundEdits } from '../src/gherkin-background-trace.js';

const refs = [
  { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' },
  { kind: 'issue' as const, identifier: 'acme/shop#7' },
];

describe('Gherkin background requirement trace', () => {
  it('applies a changed feature background to shared scenarios and retains multiple requirements', () => {
    const result = traceGherkinBackgroundEdits({
      features: [
        {
          path: 'features/orders.feature',
          backgroundSteps: [{ line: 4 }],
          rules: [],
          scenarios: [
            { line: 10, name: 'same title', references: refs },
            { line: 20, name: 'same title', references: [refs[0]!] },
            { line: 30, name: 'untouched', references: [refs[1]!] },
          ],
          changedRanges: [
            { start: 4, end: 4 },
            { start: 5, end: 5 },
          ],
        },
      ],
      linkedTargets: refs,
      inventoryComplete: true,
      scopeComplete: true,
    });
    expect(result.affectedScenarios.map(({ line, name }) => [line, name])).toEqual([
      [10, 'same title'],
      [20, 'same title'],
      [30, 'untouched'],
    ]);
    expect(result.correlation.resolved).toHaveLength(4);
    expect(result.correlation.resolved.every((row) => row.evidenceLevel === 'model_inferred')).toBe(
      true,
    );
  });

  it('keeps rule backgrounds within their rule and does not count adjacent unchanged lines', () => {
    const result = traceGherkinBackgroundEdits({
      features: [
        {
          path: 'features/rules.feature',
          backgroundSteps: [{ line: 2 }],
          rules: [
            { id: 'payments', backgroundSteps: [{ line: 12 }] },
            { id: 'returns', backgroundSteps: [{ line: 22 }] },
          ],
          scenarios: [
            { line: 15, name: 'pay', ruleId: 'payments', references: [refs[0]!] },
            { line: 25, name: 'return', ruleId: 'returns', references: [refs[1]!] },
            { line: 35, name: 'standalone', ruleId: 'returns', references: [] },
          ],
          changedRanges: [{ start: 12, end: 12 }],
        },
      ],
      linkedTargets: refs,
      inventoryComplete: true,
      scopeComplete: true,
    });
    expect(result.affectedScenarios.map((scenario) => scenario.name)).toEqual(['pay']);
    expect(result.correlation.resolved.map((row) => row.identifier)).toEqual([
      'acme/roadmap/REQ-1',
    ]);
  });

  it('retains missing and ambiguous links and makes missing links unknown with incomplete scope', () => {
    const result = traceGherkinBackgroundEdits({
      features: [
        {
          path: 'features/incomplete.feature',
          backgroundSteps: [{ line: 3 }],
          rules: [],
          scenarios: [{ line: 8, name: 'scenario', references: refs }],
          changedRanges: [{ start: 3, end: 3 }],
        },
      ],
      linkedTargets: [
        { ...refs[0]!, source: 'projects' },
        { ...refs[0]!, source: 'issue-body' },
      ],
      inventoryComplete: true,
      scopeComplete: false,
    });
    expect(result.correlation.ambiguous).toHaveLength(1);
    expect(result.correlation.missing).toEqual([
      expect.objectContaining({ identifier: 'acme/shop#7', status: 'unknown' }),
    ]);
  });

  it('includes scenarios with unknown rule membership as incomplete candidates', () => {
    const result = traceGherkinBackgroundEdits({
      features: [
        {
          path: 'features/rules.feature',
          backgroundSteps: [],
          rules: [{ id: 'payments', backgroundSteps: [{ line: 12 }] }],
          scenarios: [{ line: 18, name: 'unmapped', references: [refs[0]!] }],
          changedRanges: [{ start: 12, end: 12 }],
        },
      ],
      linkedTargets: [],
      inventoryComplete: true,
      scopeComplete: false,
    });
    expect(result.affectedScenarios).toEqual([
      { path: 'features/rules.feature', line: 18, name: 'unmapped', scope: 'incomplete' },
    ]);
    expect(result.correlation.missing).toEqual([
      expect.objectContaining({ identifier: 'acme/roadmap/REQ-1', status: 'unknown' }),
    ]);
  });

  it('rejects malformed and oversized normalized inputs', () => {
    const input = {
      features: [
        {
          path: 'features/a.feature',
          backgroundSteps: [],
          rules: [],
          scenarios: [],
          changedRanges: [],
        },
      ],
      linkedTargets: [],
      inventoryComplete: true,
      scopeComplete: true,
    };
    expect(() =>
      traceGherkinBackgroundEdits({
        ...input,
        features: [{ ...input.features[0]!, changedRanges: [{ start: 2, end: 1 }] }],
      }),
    ).toThrow();
    expect(() =>
      traceGherkinBackgroundEdits({
        ...input,
        features: Array(10001).fill(input.features[0]),
      }),
    ).toThrow();
  });
});
