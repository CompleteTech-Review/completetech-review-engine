import { describe, expect, it } from 'vitest';
import {
  detectGherkinScenarioKindCoverageLoss,
  GHERKIN_SCENARIO_KIND_COVERAGE_VERSION,
  type GherkinScenarioKindRecord,
} from '../src/gherkin-scenario-kind-coverage.js';

const req1 = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' };
const req2 = { kind: 'issue' as const, identifier: 'acme/shop#42' };

const baseScenario: GherkinScenarioKindRecord = {
  scenarioId: 'SCN-1',
  kind: 'scenario',
  path: 'features/billing.feature',
  line: 10,
  name: 'charges an order',
  references: [req1],
  cases: [
    { id: 'case-card', line: 10 },
    { id: 'case-invoice', line: 10 },
  ],
};

describe('gherkin scenario kind coverage', () => {
  it('preserves unique concrete cases across scenario-to-outline and outline-to-scenario conversions', () => {
    const scenarioToOutline = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [baseScenario],
        inventoryComplete: true,
      },
      after: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 20,
            name: 'charges an order for payment method',
            references: [req1],
            cases: [
              // Reordered rows and renamed title must not cause false loss.
              { id: 'case-invoice', line: 26, examplesLine: 24 },
              { id: 'case-card', line: 25, examplesLine: 24 },
            ],
          },
        ],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });

    expect(scenarioToOutline).toEqual({
      version: GHERKIN_SCENARIO_KIND_COVERAGE_VERSION,
      evidenceLevel: 'model_inferred',
      representsTestExecution: false,
      status: 'complete',
      inconclusiveReasons: [],
      conversions: [
        {
          scenarioId: 'SCN-1',
          fromKind: 'scenario',
          toKind: 'outline',
          beforePath: 'features/billing.feature',
          beforeLine: 10,
          beforeName: 'charges an order',
          afterPath: 'features/billing.feature',
          afterLine: 20,
          afterName: 'charges an order for payment method',
        },
      ],
      lostCases: [],
    });

    const outlineToScenario = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 20,
            name: 'charges an order for payment method',
            references: [req1],
            cases: [
              { id: 'case-card', line: 25, examplesLine: 24 },
              { id: 'case-invoice', line: 26, examplesLine: 24 },
            ],
          },
        ],
        inventoryComplete: true,
      },
      after: {
        scenarios: [baseScenario],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });

    expect(outlineToScenario.status).toBe('complete');
    expect(outlineToScenario.representsTestExecution).toBe(false);
    expect(outlineToScenario.conversions).toEqual([
      expect.objectContaining({ scenarioId: 'SCN-1', fromKind: 'outline', toKind: 'scenario' }),
    ]);
    expect(outlineToScenario.lostCases).toEqual([]);
  });

  it('reports one removed concrete case with its before source location and model_inferred evidence', () => {
    const result = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges an order',
            references: [req1],
            cases: [
              { id: 'case-card', line: 15, examplesLine: 13 },
              { id: 'case-invoice', line: 16, examplesLine: 13 },
            ],
          },
        ],
        inventoryComplete: true,
      },
      after: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'scenario',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges a card order',
            references: [req1],
            cases: [{ id: 'case-card', line: 10 }],
          },
        ],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
    expect(result.lostCases).toEqual([
      {
        requirement: req1,
        caseId: 'case-invoice',
        beforeLocations: [
          {
            scenarioId: 'SCN-1',
            scenarioKind: 'outline',
            path: 'features/billing.feature',
            line: 10,
            examplesLine: 13,
            scenarioName: 'charges an order',
          },
        ],
        conversionScenarioIds: ['SCN-1'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a removed case as lost when another scenario still covers it for the same requirement', () => {
    const result = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges an order',
            references: [req1],
            cases: [
              { id: 'case-card', line: 15, examplesLine: 13 },
              { id: 'case-invoice', line: 16, examplesLine: 13 },
            ],
          },
        ],
        inventoryComplete: true,
      },
      after: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'scenario',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges a card order',
            references: [req1],
            cases: [{ id: 'case-card', line: 10 }],
          },
          {
            scenarioId: 'SCN-2',
            kind: 'scenario',
            path: 'features/invoicing.feature',
            line: 5,
            name: 'charges an invoice order',
            references: [req1],
            cases: [{ id: 'case-invoice', line: 5 }],
          },
        ],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });

    expect(result.status).toBe('complete');
    expect(result.conversions).toHaveLength(1);
    expect(result.lostCases).toEqual([]);
  });

  it('distinguishes repeated scenario titles strictly by scenarioId, never by title or order', () => {
    const result = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'scenario',
            path: 'features/billing.feature',
            line: 10,
            name: 'applies discount',
            references: [req1],
            cases: [{ id: 'case-a', line: 10 }],
          },
          {
            scenarioId: 'SCN-2',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 30,
            name: 'applies discount',
            references: [req2],
            cases: [
              { id: 'case-b', line: 34, examplesLine: 32 },
              { id: 'case-c', line: 35, examplesLine: 32 },
            ],
          },
        ],
        inventoryComplete: true,
      },
      after: {
        scenarios: [
          // Swapped order and identical titles.
          {
            scenarioId: 'SCN-2',
            kind: 'scenario',
            path: 'features/billing.feature',
            line: 30,
            name: 'applies discount',
            references: [req2],
            cases: [{ id: 'case-b', line: 30 }],
          },
          {
            scenarioId: 'SCN-1',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 10,
            name: 'applies discount',
            references: [req1],
            cases: [{ id: 'case-a', line: 14, examplesLine: 12 }],
          },
        ],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });

    expect(result.conversions.map((c) => [c.scenarioId, c.fromKind, c.toKind])).toEqual([
      ['SCN-1', 'scenario', 'outline'],
      ['SCN-2', 'outline', 'scenario'],
    ]);
    expect(result.lostCases).toEqual([
      expect.objectContaining({
        requirement: req2,
        caseId: 'case-c',
        conversionScenarioIds: ['SCN-2'],
      }),
    ]);
  });

  it('deduplicates repeated case IDs and references and rejects duplicate scenarioIds', () => {
    const deduped = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges an order',
            references: [req1, req1],
            cases: [
              { id: 'case-a', line: 15, examplesLine: 13 },
              { id: 'case-a', line: 16, examplesLine: 13 },
              { id: 'case-b', line: 17, examplesLine: 13 },
              { id: 'case-b', line: 18, examplesLine: 13 },
            ],
          },
        ],
        inventoryComplete: true,
      },
      after: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'scenario',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges an order',
            references: [req1],
            cases: [{ id: 'case-a', line: 10 }],
          },
        ],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });

    expect(deduped.lostCases).toHaveLength(1);
    expect(deduped.lostCases[0]?.caseId).toBe('case-b');
    expect(deduped.lostCases[0]?.beforeLocations).toHaveLength(1);

    expect(() =>
      detectGherkinScenarioKindCoverageLoss({
        before: {
          scenarios: [baseScenario, { ...baseScenario, line: 40 }],
          inventoryComplete: true,
        },
        after: { scenarios: [], inventoryComplete: true },
        correspondenceComplete: true,
      }),
    ).toThrow('Invalid gherkin scenario kind coverage input');
  });

  it('withholds lost cases when examples, either inventory, or correspondence is incomplete', () => {
    const incompleteExamples = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'outline',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges an order',
            references: [req1],
            cases: [
              { id: 'case-a', line: 15, examplesLine: 13 },
              { id: 'case-b', line: 16, examplesLine: 13 },
            ],
          },
        ],
        inventoryComplete: true,
      },
      after: {
        scenarios: [
          {
            scenarioId: 'SCN-1',
            kind: 'scenario',
            path: 'features/billing.feature',
            line: 10,
            name: 'charges an order',
            references: [req1],
            cases: [{ id: 'case-a', line: 10 }],
            examplesComplete: false,
          },
        ],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });

    expect(incompleteExamples.status).toBe('inconclusive');
    expect(incompleteExamples.inconclusiveReasons).toEqual(['incomplete_examples']);
    expect(incompleteExamples.lostCases).toEqual([]);

    const incompleteAll = detectGherkinScenarioKindCoverageLoss({
      before: { scenarios: [baseScenario], inventoryComplete: false },
      after: {
        scenarios: [{ ...baseScenario, kind: 'outline', cases: [{ id: 'case-card', line: 20 }] }],
        inventoryComplete: false,
      },
      correspondenceComplete: false,
    });

    expect(incompleteAll.status).toBe('inconclusive');
    expect(incompleteAll.inconclusiveReasons).toEqual([
      'after_inventory_incomplete',
      'before_inventory_incomplete',
      'correspondence_incomplete',
    ]);
    expect(incompleteAll.lostCases).toEqual([]);
  });

  it('returns deterministic output regardless of input ordering and rejects malformed or unbounded inputs', () => {
    const inputA = {
      before: {
        scenarios: [
          {
            ...baseScenario,
            scenarioId: 'SCN-2',
            kind: 'outline' as const,
            references: [req2],
            cases: [
              { id: 'case-z', line: 22, examplesLine: 20 },
              { id: 'case-a', line: 21, examplesLine: 20 },
            ],
          },
          {
            ...baseScenario,
            scenarioId: 'SCN-1',
            kind: 'outline' as const,
            references: [req1],
            cases: [{ id: 'case-m', line: 12, examplesLine: 10 }],
          },
        ],
        inventoryComplete: true,
      },
      after: {
        scenarios: [
          { ...baseScenario, scenarioId: 'SCN-1', kind: 'scenario' as const, cases: [] },
          {
            ...baseScenario,
            scenarioId: 'SCN-2',
            kind: 'scenario' as const,
            references: [req2],
            cases: [],
          },
        ],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    };

    const inputB = {
      ...inputA,
      before: { ...inputA.before, scenarios: [...inputA.before.scenarios].reverse() },
      after: { ...inputA.after, scenarios: [...inputA.after.scenarios].reverse() },
    };

    expect(detectGherkinScenarioKindCoverageLoss(inputB)).toEqual(
      detectGherkinScenarioKindCoverageLoss(inputA),
    );

    const leaked = detectGherkinScenarioKindCoverageLoss({
      before: {
        scenarios: [{ ...baseScenario, body: 'PRIVATE' } as never],
        inventoryComplete: true,
      },
      after: {
        scenarios: [{ ...baseScenario, kind: 'outline', cases: [] }],
        inventoryComplete: true,
      },
      correspondenceComplete: true,
    });
    expect(JSON.stringify(leaked)).not.toContain('PRIVATE');

    expect(() =>
      detectGherkinScenarioKindCoverageLoss({
        before: {
          scenarios: [{ ...baseScenario, path: '../escape.feature' }],
          inventoryComplete: true,
        },
        after: { scenarios: [], inventoryComplete: true },
        correspondenceComplete: true,
      }),
    ).toThrow();
    expect(() =>
      detectGherkinScenarioKindCoverageLoss({
        before: {
          scenarios: [
            {
              ...baseScenario,
              cases: Array.from({ length: 10001 }, (_, i) => ({ id: `case-${i}`, line: 1 })),
            },
          ],
          inventoryComplete: true,
        },
        after: { scenarios: [], inventoryComplete: true },
        correspondenceComplete: true,
      }),
    ).toThrow();
  });
});
