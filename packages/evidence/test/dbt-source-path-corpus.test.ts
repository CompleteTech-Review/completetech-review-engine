import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareDbtSourceReachability } from '../src/dbt-source-reachability.js';

type Manifest = {
  nodes: Array<{ unique_id: string; resource_type: string; depends_on?: { nodes?: string[] } }>;
  sources: Array<{ unique_id: string }>;
};
type RelationshipLabel = { model_id: string; source_id: string };
type DeclarationLabel = { change: 'added' | 'removed'; source_id: string };
type CorpusCase = {
  id: string;
  base: Manifest;
  head: Manifest;
  expectedRelationships: RelationshipLabel[];
  expectedDeclarations: DeclarationLabel[];
  unavailable?: string;
};
type Corpus = { schemaVersion: number; corpusId: string; cases: CorpusCase[] };
type Observation =
  | { kind: 'relationship'; model_id: string; source_id: string }
  | { kind: 'declaration'; change: 'added' | 'removed'; source_id: string };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dbt-source-path-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'diamond-two-head-routes',
  'unused-added-declaration',
  'rerouted-existing-relationship',
  'unresolved-head-node-unavailable',
  'same-model-name-distinct-ids',
] as const;

function labelKey(label: Observation): string {
  return JSON.stringify(label);
}

function score(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(labelKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(labelKey(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('dbt-source-path-corpus-v1');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function observationsFor(item: CorpusCase): {
  observations: Observation[];
  result: ReturnType<typeof compareDbtSourceReachability>;
} {
  const result = compareDbtSourceReachability({ base: item.base, head: item.head });
  return {
    result,
    observations: [
      ...result.addedRelationships.map(({ model_id, source_id }) => ({
        kind: 'relationship' as const,
        model_id,
        source_id,
      })),
      ...(['added', 'removed'] as const).flatMap((change) =>
        result.sourceDeclarationChanges[change].map((source_id) => ({
          kind: 'declaration' as const,
          change,
          source_id,
        })),
      ),
    ],
  };
}

function expectWitnessUsesHeadEdges(item: CorpusCase, nodeIds: readonly string[]) {
  expect(nodeIds.length).toBeGreaterThanOrEqual(2);
  const nodes = new Map(item.head.nodes.map((node) => [node.unique_id, node]));
  const sourceIds = new Set(item.head.sources.map(({ unique_id }) => unique_id));
  expect(nodes.get(nodeIds[0]!)?.resource_type).toBe('model');
  expect(sourceIds.has(nodeIds.at(-1)!)).toBe(true);
  for (let index = 0; index < nodeIds.length - 1; index++) {
    expect(nodes.get(nodeIds[index]!)?.depends_on?.nodes).toContain(nodeIds[index + 1]);
  }
}

describe('dbt source-path corpus v1', () => {
  it('matches independently labeled relationships and declarations one to one per case', () => {
    const corpus = loadCorpus();
    const scoreable = corpus.cases.filter((item) => !item.unavailable);
    const expected: Observation[] = [];
    const actual: Observation[] = [];

    for (const item of scoreable) {
      const expectedForCase: Observation[] = [
        ...item.expectedRelationships.map((label) => ({ kind: 'relationship' as const, ...label })),
        ...item.expectedDeclarations.map((label) => ({ kind: 'declaration' as const, ...label })),
      ];
      const { observations, result } = observationsFor(item);
      expect(score(expectedForCase, observations), `${item.id}: observations`).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      for (const relationship of result.addedRelationships) {
        expectWitnessUsesHeadEdges(item, relationship.node_ids);
        expect(relationship.node_ids[0]).toBe(relationship.model_id);
        expect(relationship.node_ids.at(-1)).toBe(relationship.source_id);
      }
      expected.push(...expectedForCase);
      actual.push(...observations);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 9,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 9,
      recallDenominator: 9,
      precision: 1,
      recall: 1,
    });
  });

  it('records unresolved input as unavailable and proves a changed label fails', () => {
    const corpus = loadCorpus();
    const unavailable = corpus.cases.filter((item) => item.unavailable);
    expect(unavailable.map(({ id }) => id)).toEqual(['unresolved-head-node-unavailable']);
    for (const item of unavailable) {
      const { result } = observationsFor(item);
      expect(result.addedRelationships).toEqual([]);
      expect(result.diagnostics).toContainEqual({
        side: 'head',
        code: 'unresolved-node',
        model_id: 'model.pkg.keep',
        node_id: 'model.pkg.missing',
      });
    }

    const item = corpus.cases.find(({ id }) => id === 'diamond-two-head-routes')!;
    const { observations } = observationsFor(item);
    const expected: Observation[] = item.expectedRelationships.map((label) => ({
      kind: 'relationship',
      ...label,
    }));
    const altered = expected.map((label, index) =>
      index === 0 && label.kind === 'relationship'
        ? { ...label, source_id: 'source.pkg.wrong' }
        : label,
    );
    expect(score(altered, observations)).toMatchObject({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
