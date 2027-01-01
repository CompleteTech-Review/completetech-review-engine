import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluateAriaRangeConsistency } from '../src/aria-range-consistency.js';
import {
  checkAriaRangeSemantics,
  type AriaRangeAttribute,
  type AriaRangeObservation,
} from '../src/aria-range-semantics.js';

type Code = 'reversed_bounds' | 'value_out_of_range' | 'value_above_max' | 'value_below_min';
interface Label {
  caseId: string;
  path: string;
  line: number;
  column: number;
  code: Code;
}
interface Case {
  id: string;
  location: { path: string; line: number; column: number };
  role: string;
  values: Record<string, string | { dynamic: true }>;
  attributesComplete: boolean;
  labels: {
    semantics: { column: number; code: Code }[];
    consistency: { column: number; code: Code }[];
  };
}
interface Corpus {
  version: number;
  inventory: {
    version: string;
    roles: { role: string; defaultMin: number | null; defaultMax: number | null; rule: string }[];
  };
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/range-defaults-parity-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'explicit-decimal-valid',
  'explicit-decimal-reversed',
  'explicit-decimal-out-of-range',
  'two-controls-same-line-first',
  'two-controls-same-line-second',
  'role-default-inferred-violation',
  'unknown-omitted-bounds',
  'dynamic-bound',
  'indeterminate-progress',
];
const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-normalizer',
  toolVersion: '1.0.0',
};
const mappings = {
  version: 'accessfirst-map-1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: 'aria/range',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const attributeNames: Record<string, AriaRangeAttribute> = {
  min: 'aria-valuemin',
  max: 'aria-valuemax',
  now: 'aria-valuenow',
};

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => JSON.stringify(label) === JSON.stringify(observation),
    );
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

function expectedLabels(item: Case, module: 'semantics' | 'consistency'): Label[] {
  return item.labels[module].map((label) => ({
    caseId: item.id,
    path: item.location.path,
    line: item.location.line,
    column: label.column,
    code: label.code,
  }));
}

describe('AccessFirst range defaults parity corpus v1', () => {
  it('replays shared inventory inputs and scores each module against its own labels', () => {
    const corpus = loadCorpus();
    const expectedSemantics: Label[] = [];
    const actualSemantics: Label[] = [];
    const expectedConsistency: Label[] = [];
    const actualConsistency: Label[] = [];
    const seeded: string[] = [];
    const clean: string[] = [];
    const semanticsStates: Record<string, string> = {};
    const consistencyIncomplete: string[] = [];

    for (const item of corpus.cases) {
      const declarations: AriaRangeObservation['declarations'] = Object.entries(item.values).map(
        ([key, value]) => ({
          attribute: attributeNames[key]!,
          value: typeof value === 'string' ? { kind: 'literal', text: value } : { kind: 'dynamic' },
        }),
      );
      const semantics = checkAriaRangeSemantics({
        provenance,
        inventoryVersion: corpus.inventory.version,
        inventory: corpus.inventory,
        mappings,
        observations: [{ role: item.role, location: item.location, declarations }],
      }).diagnostics[0]!;
      semanticsStates[item.id] = semantics.status;
      const semanticObserved: Label[] =
        semantics.status === 'invalid'
          ? [
              {
                caseId: item.id,
                path: semantics.location.path,
                line: semantics.location.line,
                column: semantics.location.column!,
                code:
                  semantics.violation === 'inverted_bounds'
                    ? 'reversed_bounds'
                    : 'value_out_of_range',
              },
            ]
          : [];

      const values = Object.entries(item.values).map(([key, value]) => ({
        attribute: attributeNames[key]!,
        observation:
          typeof value === 'string'
            ? { kind: 'number' as const, value: Number(value) }
            : { kind: 'dynamic' as const },
      }));
      const consistency = evaluateAriaRangeConsistency({
        mapping: {
          version: corpus.inventory.version,
          roles: corpus.inventory.roles.map(({ role }) => ({
            role,
            supportsRange: true,
            wcag: ['4.1.2'],
          })),
        },
        elements: [
          {
            role: item.role,
            location: item.location,
            values,
            attributesComplete: item.attributesComplete,
          },
        ],
      });
      if (consistency.incompleteElements > 0) consistencyIncomplete.push(item.id);
      const consistencyObserved: Label[] = consistency.diagnostics.map((diagnostic) => ({
        caseId: item.id,
        path: diagnostic.location.path,
        line: diagnostic.location.line,
        column: diagnostic.location.column!,
        code: diagnostic.code,
      }));

      const caseExpectedSemantics = expectedLabels(item, 'semantics');
      const caseExpectedConsistency = expectedLabels(item, 'consistency');
      expect(
        score(caseExpectedSemantics, semanticObserved),
        `${item.id}: semantics labels`,
      ).toMatchObject({ falsePositives: 0, misses: 0 });
      expect(
        score(caseExpectedConsistency, consistencyObserved),
        `${item.id}: consistency labels`,
      ).toMatchObject({ falsePositives: 0, misses: 0 });
      if (caseExpectedSemantics.length + caseExpectedConsistency.length > 0) seeded.push(item.id);
      else clean.push(item.id);
      expectedSemantics.push(...caseExpectedSemantics);
      actualSemantics.push(...semanticObserved);
      expectedConsistency.push(...caseExpectedConsistency);
      actualConsistency.push(...consistencyObserved);
    }

    const semanticsScore = score(expectedSemantics, actualSemantics);
    const consistencyScore = score(expectedConsistency, actualConsistency);
    console.info('range semantics labels', semanticsScore);
    console.info('range consistency labels', consistencyScore);
    console.info('seeded cases', seeded);
    console.info('clean cases', clean);
    console.info('semantics states', semanticsStates);
    console.info('consistency incomplete cases', consistencyIncomplete);
    expect(semanticsScore).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(consistencyScore).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(semanticsStates['unknown-omitted-bounds']).toBe('inconclusive');
    expect(semanticsStates['dynamic-bound']).toBe('inconclusive');
    expect(semanticsStates['indeterminate-progress']).toBe('indeterminate');
    expect(consistencyIncomplete).toEqual(['dynamic-bound']);
    expect(seeded).toEqual([
      'explicit-decimal-reversed',
      'explicit-decimal-out-of-range',
      'two-controls-same-line-first',
      'two-controls-same-line-second',
      'role-default-inferred-violation',
    ]);
    expect(clean).toEqual([
      'explicit-decimal-valid',
      'unknown-omitted-bounds',
      'dynamic-bound',
      'indeterminate-progress',
    ]);
  });

  it('demonstrates that a perturbed hand label lowers recall', () => {
    const expected: Label[] = [
      { caseId: 'one', path: 'src/ranges.tsx', line: 9, column: 5, code: 'reversed_bounds' },
    ];
    const perturbed = [{ ...expected[0]!, code: 'value_out_of_range' as const }];
    expect(score(expected, perturbed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
