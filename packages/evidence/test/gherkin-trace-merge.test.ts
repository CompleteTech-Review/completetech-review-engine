import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinTraceMerge,
  GHERKIN_TRACE_MERGE_LIMITS,
  GHERKIN_TRACE_MERGE_VERSION,
  type GherkinMergedOutcomeLoss,
  type GherkinTraceMergeInput,
  type GherkinTraceMergeUnassessed,
} from '../src/gherkin-trace-merge.js';

interface CorpusCase {
  id: string;
  classification: 'defect' | 'clean' | 'unknown';
  description: string;
  input: GherkinTraceMergeInput;
  expectedFindings: GherkinMergedOutcomeLoss[];
  expectedUnassessed: GherkinTraceMergeUnassessed[];
}

interface Corpus {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/gherkin-trace-merge-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'merge-drops-outcome-keeps-all-tags',
  'two-features-same-title',
  'merge-drops-outcome-and-link',
  'outcome-retained-through-other-mapped-scenario',
  'harmless-deduplication',
  'ambiguous-authorized-link',
  'partial-step-inventory-successor',
  'partial-step-inventory-predecessor',
  'incomplete-target-inventory-unknown-link',
] as const;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonicalize(v)]),
    );
  }
  return value;
}

function witnessKey(value: object): string {
  return JSON.stringify(canonicalize(value));
}

function scoreExactWitness<T extends object>(actual: readonly T[], expected: readonly T[]) {
  const remaining = expected.map(witnessKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(witnessKey(item));
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('gherkin-trace-merge-v1');
  expect(corpus.checkerVersion).toBe(GHERKIN_TRACE_MERGE_VERSION);
  expect(corpus.scope).toMatch(/offline synthetic/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

describe('analyzeGherkinTraceMerge', () => {
  it('reports missing requirement outcomes when merged scenario keeps every tag and preserves source lines', () => {
    const input: GherkinTraceMergeInput = deepFreeze({
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/orders.feature',
            featureTitle: 'Orders',
            line: 10,
            name: 'applies discount',
            references: [{ kind: 'issue', identifier: 'acme/shop#1' }],
            outcomes: [
              { id: 'then_discount_applied', line: 14 },
              { id: 'then_total_computed', line: 15 },
            ],
          },
          {
            id: 'p2',
            path: 'features/orders.feature',
            featureTitle: 'Orders',
            line: 22,
            name: 'records tax audit',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
            outcomes: [
              { id: 'then_tax_audit_saved', line: 26 },
              { id: 'then_total_computed', line: 27 },
            ],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 's1',
            path: 'features/orders.feature',
            featureTitle: 'Orders',
            line: 10,
            name: 'processes discounted order with tax',
            references: [
              { kind: 'issue', identifier: 'acme/shop#1' },
              { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
            ],
            outcomes: [
              { id: 'then_discount_applied', line: 14 },
              { id: 'then_total_computed', line: 15 },
            ],
          },
        ],
      },
      mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p2'] }],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#1', source: 'issue-body' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2', source: 'projects' },
      ],
      inventoryComplete: true,
    });

    const result = analyzeGherkinTraceMerge(input);

    expect(result.version).toBe(GHERKIN_TRACE_MERGE_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.unassessed).toEqual([]);
    expect(result.findings).toEqual([
      {
        requirement: {
          kind: 'project_requirement',
          identifier: 'acme/roadmap/REQ-2',
          source: 'projects',
        },
        missingOutcomeId: 'then_tax_audit_saved',
        formerAssertions: [
          {
            scenarioId: 'p2',
            path: 'features/orders.feature',
            featureTitle: 'Orders',
            scenarioLine: 22,
            scenarioName: 'records tax audit',
            assertionLine: 26,
          },
        ],
        retainedScenario: {
          scenarioId: 's1',
          path: 'features/orders.feature',
          featureTitle: 'Orders',
          line: 10,
          name: 'processes discounted order with tax',
        },
        successorRetainsRequirementLink: true,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps two features with the same title isolated and preserves exact file coordinates', () => {
    const result = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'a1',
            path: 'features/a/checkout.feature',
            featureTitle: 'Checkout',
            line: 5,
            name: 'handles payment',
            references: [{ kind: 'issue', identifier: 'acme/web#1' }],
            outcomes: [{ id: 'then_ok', line: 9 }],
          },
          {
            id: 'a2',
            path: 'features/a/checkout.feature',
            featureTitle: 'Checkout',
            line: 12,
            name: 'handles audit',
            references: [{ kind: 'issue', identifier: 'acme/web#2' }],
            outcomes: [{ id: 'then_audit', line: 16 }],
          },
          {
            id: 'b1',
            path: 'features/b/checkout.feature',
            featureTitle: 'Checkout',
            line: 5,
            name: 'handles payment',
            references: [{ kind: 'issue', identifier: 'acme/api#1' }],
            outcomes: [{ id: 'then_ok', line: 9 }],
          },
          {
            id: 'b2',
            path: 'features/b/checkout.feature',
            featureTitle: 'Checkout',
            line: 12,
            name: 'handles audit',
            references: [{ kind: 'issue', identifier: 'acme/api#2' }],
            outcomes: [{ id: 'then_audit', line: 16 }],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 'a-merged',
            path: 'features/a/checkout.feature',
            featureTitle: 'Checkout',
            line: 5,
            name: 'handles payment',
            references: [
              { kind: 'issue', identifier: 'acme/web#1' },
              { kind: 'issue', identifier: 'acme/web#2' },
            ],
            outcomes: [{ id: 'then_ok', line: 9 }],
          },
          {
            id: 'b-merged',
            path: 'features/b/checkout.feature',
            featureTitle: 'Checkout',
            line: 5,
            name: 'handles payment',
            references: [
              { kind: 'issue', identifier: 'acme/api#1' },
              { kind: 'issue', identifier: 'acme/api#2' },
            ],
            outcomes: [
              { id: 'then_ok', line: 9 },
              { id: 'then_audit', line: 10 },
            ],
          },
        ],
      },
      mappings: [
        { successorId: 'a-merged', predecessorIds: ['a1', 'a2'] },
        { successorId: 'b-merged', predecessorIds: ['b1', 'b2'] },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/web#1' },
        { kind: 'issue', identifier: 'acme/web#2' },
        { kind: 'issue', identifier: 'acme/api#1' },
        { kind: 'issue', identifier: 'acme/api#2' },
      ],
      inventoryComplete: true,
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.retainedScenario.path).toBe('features/a/checkout.feature');
    expect(result.findings[0]?.formerAssertions[0]?.path).toBe('features/a/checkout.feature');
    expect(result.findings[0]?.requirement.identifier).toBe('acme/web#2');
  });

  it('treats outcomes retained through another mapped scenario for the same requirement as clean, but rejects unmapped or differently linked scenarios', () => {
    const basePrevious = {
      scenarios: [
        {
          id: 'p1',
          path: 'features/flow.feature',
          line: 4,
          name: 'step one',
          references: [{ kind: 'issue' as const, identifier: 'acme/app#1' }],
          outcomes: [{ id: 'then_one', line: 8 }],
        },
        {
          id: 'p2',
          path: 'features/flow.feature',
          line: 12,
          name: 'step two',
          references: [{ kind: 'issue' as const, identifier: 'acme/app#2' }],
          outcomes: [
            { id: 'then_one', line: 16 },
            { id: 'then_two', line: 17 },
          ],
        },
        {
          id: 'p3',
          path: 'features/flow.feature',
          line: 24,
          name: 'sibling',
          references: [{ kind: 'issue' as const, identifier: 'acme/app#2' }],
          outcomes: [{ id: 'then_two', line: 28 }],
        },
      ],
    };

    const retainedBySiblingMapping = analyzeGherkinTraceMerge({
      previous: basePrevious,
      head: {
        scenarios: [
          {
            id: 's-merged',
            path: 'features/flow.feature',
            line: 4,
            name: 'merged flow',
            references: [
              { kind: 'issue', identifier: 'acme/app#1' },
              { kind: 'issue', identifier: 'acme/app#2' },
            ],
            outcomes: [{ id: 'then_one', line: 8 }],
          },
          {
            id: 's-sibling',
            path: 'features/flow.feature',
            line: 24,
            name: 'sibling kept',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [{ id: 'then_two', line: 28 }],
          },
        ],
      },
      mappings: [
        { successorId: 's-merged', predecessorIds: ['p1', 'p2'] },
        { successorId: 's-sibling', predecessorIds: ['p3'] },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#1' },
        { kind: 'issue', identifier: 'acme/app#2' },
      ],
      inventoryComplete: true,
    });
    expect(retainedBySiblingMapping.findings).toEqual([]);
    expect(retainedBySiblingMapping.unassessed).toEqual([]);

    const unmappedHeadDoesNotRetain = analyzeGherkinTraceMerge({
      previous: basePrevious,
      head: {
        scenarios: [
          {
            id: 's-merged',
            path: 'features/flow.feature',
            line: 4,
            name: 'merged flow',
            references: [
              { kind: 'issue', identifier: 'acme/app#1' },
              { kind: 'issue', identifier: 'acme/app#2' },
            ],
            outcomes: [{ id: 'then_one', line: 8 }],
          },
          {
            id: 's-unmapped',
            path: 'features/flow.feature',
            line: 24,
            name: 'unmapped scenario',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [{ id: 'then_two', line: 28 }],
          },
        ],
      },
      mappings: [{ successorId: 's-merged', predecessorIds: ['p1', 'p2'] }],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#1' },
        { kind: 'issue', identifier: 'acme/app#2' },
      ],
      inventoryComplete: true,
    });
    expect(unmappedHeadDoesNotRetain.findings.map((f) => f.missingOutcomeId)).toEqual(['then_two']);

    const mappedDifferentRequirementDoesNotRetain = analyzeGherkinTraceMerge({
      previous: basePrevious,
      head: {
        scenarios: [
          {
            id: 's-merged',
            path: 'features/flow.feature',
            line: 4,
            name: 'merged flow',
            references: [
              { kind: 'issue', identifier: 'acme/app#1' },
              { kind: 'issue', identifier: 'acme/app#2' },
            ],
            outcomes: [{ id: 'then_one', line: 8 }],
          },
          {
            id: 's-other-req',
            path: 'features/flow.feature',
            line: 24,
            name: 'other requirement',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_two', line: 28 }],
          },
        ],
      },
      mappings: [
        { successorId: 's-merged', predecessorIds: ['p1', 'p2'] },
        { successorId: 's-other-req', predecessorIds: ['p3'] },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#1' },
        { kind: 'issue', identifier: 'acme/app#2' },
      ],
      inventoryComplete: true,
    });
    expect(mappedDifferentRequirementDoesNotRetain.findings.map((f) => f.missingOutcomeId)).toEqual(
      ['then_two'],
    );
  });

  it('enforces authorization boundaries: denies unauthorized references and keeps ambiguous or incomplete links unassessed', () => {
    const unauthorizedResult = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/auth.feature',
            line: 5,
            name: 'authorized',
            references: [{ kind: 'issue', identifier: 'acme/app#10' }],
            outcomes: [{ id: 'then_allowed', line: 9 }],
          },
          {
            id: 'p2',
            path: 'features/auth.feature',
            line: 14,
            name: 'unauthorized',
            references: [{ kind: 'issue', identifier: 'acme/app#999' }],
            outcomes: [{ id: 'then_denied_ref_outcome', line: 18 }],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 's1',
            path: 'features/auth.feature',
            line: 5,
            name: 'merged',
            references: [
              { kind: 'issue', identifier: 'acme/app#10' },
              { kind: 'issue', identifier: 'acme/app#999' },
            ],
            outcomes: [{ id: 'then_allowed', line: 9 }],
          },
        ],
      },
      mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p2'] }],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/app#10' }],
      inventoryComplete: true,
    });

    expect(unauthorizedResult.findings).toEqual([]);
    expect(unauthorizedResult.unassessed).toEqual([]);
    expect(unauthorizedResult.correlation.previous.missing).toEqual([
      {
        path: 'features/auth.feature',
        line: 14,
        scenario: 'unauthorized',
        kind: 'issue',
        identifier: 'acme/app#999',
        status: 'missing',
      },
    ]);

    const mixedAmbiguousAndDefect = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/auth.feature',
            line: 5,
            name: 'authorized loss',
            references: [{ kind: 'issue', identifier: 'acme/app#10' }],
            outcomes: [{ id: 'then_lost_auth', line: 9 }],
          },
          {
            id: 'p2',
            path: 'features/auth.feature',
            line: 14,
            name: 'ambiguous link',
            references: [{ kind: 'issue', identifier: 'acme/app#20' }],
            outcomes: [{ id: 'then_ambig', line: 18 }],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 's1',
            path: 'features/auth.feature',
            line: 5,
            name: 'merged',
            references: [
              { kind: 'issue', identifier: 'acme/app#10' },
              { kind: 'issue', identifier: 'acme/app#20' },
            ],
            outcomes: [],
          },
        ],
      },
      mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p2'] }],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#10' },
        { kind: 'issue', identifier: 'acme/app#20', source: 'issue-body' },
        { kind: 'issue', identifier: 'acme/app#20', source: 'projects' },
      ],
      inventoryComplete: true,
    });

    expect(mixedAmbiguousAndDefect.findings.map((f) => f.requirement.identifier)).toEqual([
      'acme/app#10',
    ]);
    expect(
      mixedAmbiguousAndDefect.unassessed.map((u) => [u.stage, u.reason, u.requirement?.identifier]),
    ).toEqual([
      ['head', 'ambiguous_link', 'acme/app#20'],
      ['previous', 'ambiguous_link', 'acme/app#20'],
    ]);
  });

  it('keeps partial step inventories and incomplete mappings unassessed without false defects', () => {
    const partialOtherMapped = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/part.feature',
            line: 5,
            name: 'first',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_a', line: 9 }],
          },
          {
            id: 'p2',
            path: 'features/part.feature',
            line: 14,
            name: 'second',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [{ id: 'then_b', line: 18 }],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 's1',
            path: 'features/part.feature',
            line: 5,
            name: 'merged',
            references: [
              { kind: 'issue', identifier: 'acme/app#1' },
              { kind: 'issue', identifier: 'acme/app#2' },
            ],
            outcomes: [{ id: 'then_a', line: 9 }],
          },
          {
            id: 's2',
            path: 'features/part.feature',
            line: 22,
            name: 'partial sibling',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [],
            stepInventoryComplete: false,
          },
        ],
      },
      mappings: [
        { successorId: 's1', predecessorIds: ['p1', 'p2'] },
        { successorId: 's2', predecessorIds: ['p2'] },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#1' },
        { kind: 'issue', identifier: 'acme/app#2' },
      ],
      inventoryComplete: true,
    });
    expect(partialOtherMapped.findings).toEqual([]);
    expect(partialOtherMapped.unassessed).toEqual([
      {
        stage: 'head',
        reason: 'partial_step_inventory',
        scenario: {
          scenarioId: 's2',
          path: 'features/part.feature',
          line: 22,
          name: 'partial sibling',
        },
        evidenceLevel: 'model_inferred',
      },
    ]);

    const incompleteMapping = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/part.feature',
            line: 5,
            name: 'first',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_a', line: 9 }],
          },
          {
            id: 'p2',
            path: 'features/part.feature',
            line: 14,
            name: 'second',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [{ id: 'then_b', line: 18 }],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 's1',
            path: 'features/part.feature',
            line: 5,
            name: 'merged',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_a', line: 9 }],
          },
        ],
      },
      mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p2'], mappingComplete: false }],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#1' },
        { kind: 'issue', identifier: 'acme/app#2' },
      ],
      inventoryComplete: true,
    });
    expect(incompleteMapping.findings).toEqual([]);
    expect(incompleteMapping.unassessed).toEqual([
      {
        stage: 'merge',
        reason: 'incomplete_mapping',
        scenario: {
          scenarioId: 's1',
          path: 'features/part.feature',
          line: 5,
          name: 'merged',
        },
        evidenceLevel: 'model_inferred',
      },
    ]);

    const revisionPartial = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/part.feature',
            line: 5,
            name: 'first',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_a', line: 9 }],
          },
          {
            id: 'p2',
            path: 'features/part.feature',
            line: 14,
            name: 'second',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [{ id: 'then_b', line: 18 }],
          },
        ],
      },
      head: {
        stepInventoryComplete: false,
        scenarios: [
          {
            id: 's1',
            path: 'features/part.feature',
            line: 5,
            name: 'merged',
            references: [
              { kind: 'issue', identifier: 'acme/app#1' },
              { kind: 'issue', identifier: 'acme/app#2' },
            ],
            outcomes: [],
          },
        ],
      },
      mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p2'] }],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#1' },
        { kind: 'issue', identifier: 'acme/app#2' },
      ],
      inventoryComplete: true,
    });
    expect(revisionPartial.findings).toEqual([]);
    expect(
      revisionPartial.unassessed.map((u) => [u.stage, u.reason, u.scenario.scenarioId]),
    ).toEqual([['head', 'partial_step_inventory', 's1']]);

    const mixedCompleteAndPartialPredecessor = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'constructor',
            path: 'features/part.feature',
            line: 5,
            name: 'complete predecessor',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: '__proto__', line: 9 }],
          },
          {
            id: 'toString',
            path: 'features/part.feature',
            line: 14,
            name: 'partial predecessor',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [{ id: 'then_b', line: 18 }],
            stepInventoryComplete: false,
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 'valueOf',
            path: 'features/part.feature',
            line: 5,
            name: 'merged',
            references: [
              { kind: 'issue', identifier: 'acme/app#1' },
              { kind: 'issue', identifier: 'acme/app#2' },
            ],
            outcomes: [],
          },
        ],
      },
      mappings: [{ successorId: 'valueOf', predecessorIds: ['constructor', 'toString'] }],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/app#1' },
        { kind: 'issue', identifier: 'acme/app#2' },
      ],
      inventoryComplete: true,
    });
    expect(
      mixedCompleteAndPartialPredecessor.findings.map((f) => [
        f.requirement.identifier,
        f.missingOutcomeId,
      ]),
    ).toEqual([['acme/app#1', '__proto__']]);
    expect(
      mixedCompleteAndPartialPredecessor.unassessed.map((u) => [
        u.stage,
        u.reason,
        u.scenario.scenarioId,
      ]),
    ).toEqual([['previous', 'partial_step_inventory', 'toString']]);
  });

  it('deduplicates repeated missing assertions across predecessors while preserving all former assertion lines', () => {
    const result = analyzeGherkinTraceMerge({
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/dup.feature',
            line: 5,
            name: 'first',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_shared', line: 9 }],
          },
          {
            id: 'p2',
            path: 'features/dup.feature',
            line: 14,
            name: 'second',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_shared', line: 18 }],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 's1',
            path: 'features/dup.feature',
            line: 5,
            name: 'merged',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [],
          },
        ],
      },
      mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p2'] }],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/app#1' }],
      inventoryComplete: true,
    });

    expect(result.findings).toHaveLength(1);
    expect(
      result.findings[0]?.formerAssertions.map((a) => [a.scenarioId, a.assertionLine]),
    ).toEqual([
      ['p1', 9],
      ['p2', 18],
    ]);
  });

  it('rejects malformed or out-of-bounds inputs without mutating inputs or echoing secrets', () => {
    const validBase: GherkinTraceMergeInput = {
      previous: {
        scenarios: [
          {
            id: 'p1',
            path: 'features/a.feature',
            line: 5,
            name: 'one',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_one', line: 9 }],
          },
          {
            id: 'p2',
            path: 'features/a.feature',
            line: 12,
            name: 'two',
            references: [{ kind: 'issue', identifier: 'acme/app#2' }],
            outcomes: [{ id: 'then_two', line: 16 }],
          },
        ],
      },
      head: {
        scenarios: [
          {
            id: 's1',
            path: 'features/a.feature',
            line: 5,
            name: 'merged',
            references: [{ kind: 'issue', identifier: 'acme/app#1' }],
            outcomes: [{ id: 'then_one', line: 9 }],
          },
        ],
      },
      mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p2'] }],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/app#1' }],
      inventoryComplete: true,
    };

    const badCases: GherkinTraceMergeInput[] = [
      // Unknown predecessor ID
      {
        ...validBase,
        mappings: [{ successorId: 's1', predecessorIds: ['p1', 'missing-secret-id'] }],
      },
      // Unknown successor ID
      {
        ...validBase,
        mappings: [{ successorId: 'missing-successor', predecessorIds: ['p1', 'p2'] }],
      },
      // Empty predecessorIds
      {
        ...validBase,
        mappings: [{ successorId: 's1', predecessorIds: [] }],
      },
      // Duplicate predecessorId in mapping
      {
        ...validBase,
        mappings: [{ successorId: 's1', predecessorIds: ['p1', 'p1'] }],
      },
      // Duplicate successorId across mappings
      {
        ...validBase,
        mappings: [
          { successorId: 's1', predecessorIds: ['p1'] },
          { successorId: 's1', predecessorIds: ['p2'] },
        ],
      },
      // Path traversal
      {
        ...validBase,
        previous: {
          scenarios: [
            { ...validBase.previous.scenarios[0]!, path: '../secret.feature' },
            validBase.previous.scenarios[1]!,
          ],
        },
      },
      // Control character in outcome id
      {
        ...validBase,
        previous: {
          scenarios: [
            {
              ...validBase.previous.scenarios[0]!,
              outcomes: [{ id: 'then_bad\nline', line: 9 }],
            },
            validBase.previous.scenarios[1]!,
          ],
        },
      },
      // Line out of bounds
      {
        ...validBase,
        previous: {
          scenarios: [
            {
              ...validBase.previous.scenarios[0]!,
              outcomes: [{ id: 'then_one', line: GHERKIN_TRACE_MERGE_LIMITS.maxLine + 1 }],
            },
            validBase.previous.scenarios[1]!,
          ],
        },
      },
      // Exceeds maxOutcomesPerScenario
      {
        ...validBase,
        previous: {
          scenarios: [
            {
              ...validBase.previous.scenarios[0]!,
              outcomes: Array.from(
                { length: GHERKIN_TRACE_MERGE_LIMITS.maxOutcomesPerScenario + 1 },
                (_, i) => ({ id: `then_${i}`, line: i + 1 }),
              ),
            },
            validBase.previous.scenarios[1]!,
          ],
        },
      },
    ];

    for (const badInput of badCases) {
      const frozen = deepFreeze(badInput);
      expect(() => analyzeGherkinTraceMerge(frozen)).toThrow('Invalid gherkin trace merge input');
    }
  });

  it('bounds and deterministically truncates oversized finding output', () => {
    // 5 predecessors x 250 distinct outcomes = 1250 missing outcomes (> maxOutputFindings = 1000)
    const predecessors = Array.from({ length: 5 }, (_, pIndex) => ({
      id: `p-${pIndex}`,
      path: 'features/bulk.feature',
      line: pIndex * 300 + 1,
      name: `scenario ${pIndex}`,
      references: [{ kind: 'issue' as const, identifier: `acme/bulk#${pIndex + 1}` }],
      outcomes: Array.from({ length: 250 }, (_, oIndex) => ({
        id: `then_${String(pIndex).padStart(2, '0')}_${String(oIndex).padStart(3, '0')}`,
        line: pIndex * 300 + oIndex + 2,
      })),
    }));

    const result = analyzeGherkinTraceMerge({
      previous: { scenarios: predecessors },
      head: {
        scenarios: [
          {
            id: 's-merged',
            path: 'features/bulk.feature',
            line: 1,
            name: 'merged bulk',
            references: predecessors.map((_, i) => ({
              kind: 'issue' as const,
              identifier: `acme/bulk#${i + 1}`,
            })),
            outcomes: [],
          },
        ],
      },
      mappings: [
        {
          successorId: 's-merged',
          predecessorIds: predecessors.map((p) => p.id),
        },
      ],
      linkedTargets: predecessors.map((_, i) => ({
        kind: 'issue' as const,
        identifier: `acme/bulk#${i + 1}`,
      })),
      inventoryComplete: true,
    });

    expect(result.totalFindings).toBe(1250);
    expect(result.findings).toHaveLength(GHERKIN_TRACE_MERGE_LIMITS.maxOutputFindings);
    expect(result.truncated).toBe(true);
    expect(result.findings[0]?.requirement.identifier).toBe('acme/bulk#1');
    expect(result.findings[0]?.missingOutcomeId).toBe('then_00_000');
  });
});

describe('SpecTrace Gherkin trace-merge corpus v1', () => {
  it('replays local fixture and scores defect witnesses and unknowns separately with precision and recall', () => {
    const corpus = loadCorpus();
    const defectActual: GherkinMergedOutcomeLoss[] = [];
    const defectExpected: GherkinMergedOutcomeLoss[] = [];
    const unknownActual: GherkinTraceMergeUnassessed[] = [];
    const unknownExpected: GherkinTraceMergeUnassessed[] = [];

    let cleanCaseCount = 0;
    let cleanCaseFalsePositives = 0;
    let unknownCaseDefectFalsePositives = 0;

    for (const entry of corpus.cases) {
      const observed = analyzeGherkinTraceMerge(deepFreeze(entry.input));
      expect(observed.version).toBe(corpus.checkerVersion);
      expect(observed.evidenceLevel).toBe('model_inferred');
      expect(observed.representsTestExecution).toBe(false);

      const findingScore = scoreExactWitness(observed.findings, entry.expectedFindings);
      expect(findingScore.falsePositives, `${entry.id}: unexpected findings`).toBe(0);
      expect(findingScore.falseNegatives, `${entry.id}: missed findings`).toBe(0);

      const unknownScore = scoreExactWitness(observed.unassessed, entry.expectedUnassessed);
      expect(unknownScore.falsePositives, `${entry.id}: unexpected unassessed`).toBe(0);
      expect(unknownScore.falseNegatives, `${entry.id}: missed unassessed`).toBe(0);

      if (entry.classification === 'clean') {
        cleanCaseCount += 1;
        cleanCaseFalsePositives += observed.findings.length;
      }
      if (entry.classification === 'unknown') {
        unknownCaseDefectFalsePositives += observed.findings.length;
      }

      defectActual.push(...observed.findings);
      defectExpected.push(...entry.expectedFindings);
      unknownActual.push(...observed.unassessed);
      unknownExpected.push(...entry.expectedUnassessed);
    }

    const defectMetrics = scoreExactWitness(defectActual, defectExpected);
    const unknownMetrics = scoreExactWitness(unknownActual, unknownExpected);

    console.info(`defects: ${JSON.stringify(defectMetrics)}`);
    console.info(`unknowns: ${JSON.stringify(unknownMetrics)}`);
    console.info(
      `cleanCases: ${JSON.stringify({ total: cleanCaseCount, falsePositives: cleanCaseFalsePositives })}`,
    );

    expect(cleanCaseCount).toBe(2);
    expect(cleanCaseFalsePositives).toBe(0);
    expect(unknownCaseDefectFalsePositives).toBe(0);
    expect(defectMetrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownMetrics).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a mutated witness coordinate as one false positive and one miss and prevents duplicate label consumption', () => {
    const corpus = loadCorpus();
    const defectCase = corpus.cases.find((c) => c.id === 'merge-drops-outcome-keeps-all-tags')!;
    const observed = analyzeGherkinTraceMerge(defectCase.input);
    const finding = observed.findings[0]!;

    const wrongAssertionLine: GherkinMergedOutcomeLoss = {
      ...finding,
      formerAssertions: [{ ...finding.formerAssertions[0]!, assertionLine: 999 }],
    };
    expect(scoreExactWitness([finding], [wrongAssertionLine])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });

    const wrongRetainedLine: GherkinMergedOutcomeLoss = {
      ...finding,
      retainedScenario: { ...finding.retainedScenario, line: 999 },
    };
    expect(scoreExactWitness([finding], [wrongRetainedLine])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });

    expect(scoreExactWitness([finding, finding], [finding])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
