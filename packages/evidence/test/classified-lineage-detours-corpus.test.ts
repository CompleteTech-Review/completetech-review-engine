import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  projectDbtClassifiedLineageBypass,
  type DbtClassifiedLineageBypass,
  type DbtClassifiedLineageBypassDiagnostic,
  type DbtLineageBypassRequirement,
  type DbtLineageSourceClassification,
} from '../src/dbt-classified-lineage-bypass.js';

type Graph = Record<string, string[]>;
type RevisionPair = { id: string; before: string; head: string };
type Corpus = {
  version: number;
  models: Graph;
  revisions: Record<string, Graph>;
  classifications: DbtLineageSourceClassification[];
  requirements: DbtLineageBypassRequirement[];
  cases: (RevisionPair & { expected: DbtClassifiedLineageBypass[] })[];
  unsupported: (RevisionPair & {
    incompleteSource?: string;
    diagnostics: DbtClassifiedLineageBypassDiagnostic[];
  })[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/classified-lineage-detours-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;
const sources = corpus.classifications.map(({ sourceId }) => sourceId);

function graph(revision: string): Graph {
  const changes = corpus.revisions[revision];
  if (!changes) throw new Error(`Unknown revision ${revision}`);
  return { ...corpus.models, ...changes };
}

function manifest(models: Graph) {
  return {
    nodes: Object.entries(models).map(([unique_id, nodes]) => ({
      unique_id,
      resource_type: 'model',
      depends_on: { nodes },
    })),
    sources: sources.map((unique_id) => ({ unique_id })),
  };
}

// Exhaust the tiny fixture graph with path-local visits, including shared suffixes.
function paths(models: Graph, id: string, prefix: string[] = []): string[][] {
  if (prefix.includes(id)) return [];
  const path = [...prefix, id];
  if (sources.includes(id)) return [path];
  const dependencies = models[id];
  if (!dependencies) throw new Error(`Unresolved fixture node ${id}`);
  return dependencies.flatMap((child) => paths(models, child, path));
}

function detours(routes: string[][], requirement: DbtLineageBypassRequirement) {
  return routes.filter(
    (route) =>
      route.at(-1) === requirement.sourceId &&
      !route.slice(1, -1).some((id) => requirement.acceptableIntermediateNodeIds.includes(id)),
  );
}

function enumerate(before: Graph, head: Graph): DbtClassifiedLineageBypass[] {
  const findings: DbtClassifiedLineageBypass[] = [];
  for (const requirement of corpus.requirements) {
    const { modelId, sourceId, acceptableIntermediateNodeIds } = requirement;
    const prior = paths(before, modelId);
    const current = paths(head, modelId);
    const reachable = new Set(prior.map((path) => path.at(-1)));
    expect(reachable.has(sourceId)).toBe(true);
    expect(new Set(current.map((path) => path.at(-1)))).toEqual(reachable);
    const candidates = detours(current, requirement);
    if (detours(prior, requirement).length || !candidates.length) continue;

    const distance = Math.min(...candidates.map((path) => path.length - 1));
    const shortest = candidates.filter((path) => path.length - 1 === distance);
    shortest.sort((left, right) => {
      const index = left.findIndex((id, i) => id !== right[i]);
      if (index === -1) return 0;
      return left[index]! < right[index]! ? -1 : 1;
    });
    findings.push({
      modelId,
      sourceId,
      nodeIds: shortest[0]!,
      acceptableIntermediateNodeIds: [...acceptableIntermediateNodeIds].sort(),
      evidenceLevel: 'model_inferred',
    });
  }
  return findings;
}

type Observation = { caseId: string; bypass: DbtClassifiedLineageBypass };

function score(actual: Observation[], expected: Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const matches = expected.length - remaining.length;
  return {
    matches,
    extras: actual.length - matches,
    misses: remaining.length,
    precision: actual.length ? matches / actual.length : null,
    recall: expected.length ? matches / expected.length : null,
  };
}

function replay({ before, head }: RevisionPair, classifications = corpus.classifications) {
  return projectDbtClassifiedLineageBypass({
    before: manifest(graph(before)),
    head: manifest(graph(head)),
    requirements: corpus.requirements,
    classifications,
  });
}

describe('classified lineage detours corpus v1', () => {
  it('pins the one-edge repair, surviving covered path and competing bypass distances', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, before, head }) => [id, before, head])).toEqual([
      ['seeded', 'covered', 'detour'],
      ['repaired', 'detour', 'covered'],
      ['other-source', 'covered', 'direct'],
      ['already-open', 'detour', 'shortened'],
      ['second-intermediate', 'covered', 'also-covered'],
    ]);
    const covered = graph('covered');
    const seeded = graph('detour');
    const root = 'model.ember.rollup';
    expect(seeded).toEqual({ ...covered, [root]: [...covered[root]!, 'model.ember.fork'] });
    const requirement = corpus.requirements.find(
      ({ modelId, sourceId }) => modelId === root && sourceId === 'source.ember.raw.orders',
    )!;
    const routes = paths(seeded, root);
    expect(routes).toContainEqual([root, 'model.ember.mask', requirement.sourceId]);
    expect(
      detours(routes, requirement)
        .map((path) => path.length - 1)
        .sort((a, b) => a - b),
    ).toEqual([4, 4, 5]);
    expect(detours(paths(covered, root), requirement)).toEqual([]);
    expect(corpus.requirements).toContainEqual({
      modelId: 'model.frost.rollup',
      sourceId: 'source.frost.raw.orders',
      acceptableIntermediateNodeIds: ['model.frost.mask'],
    });
    expect(paths(seeded, 'model.frost.rollup')).toEqual([
      ['model.frost.rollup', 'model.frost.mask', 'source.frost.raw.orders'],
    ]);
  });

  it('keeps the same witness when model and dependency order are reversed', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'seeded')!;
    const head = manifest(graph(seeded.head));
    const result = projectDbtClassifiedLineageBypass({
      before: manifest(graph(seeded.before)),
      head: {
        ...head,
        nodes: head.nodes.reverse().map((node) => ({
          ...node,
          depends_on: { nodes: node.depends_on.nodes.toReversed() },
        })),
      },
      classifications: corpus.classifications,
      requirements: corpus.requirements,
    });
    expect(result.bypasses).toEqual(seeded.expected);
    expect(result.diagnostics).toEqual([]);
  });

  it('checks the hand labels by enumeration and scores each complete case one to one', () => {
    const actual: Observation[] = [];
    const expected: Observation[] = [];
    for (const item of corpus.cases) {
      const { id, before, head } = item;
      expect(enumerate(graph(before), graph(head)), id).toEqual(item.expected);
      const result = replay(item);
      expect(result.validatorVersion, id).toBe('1.0.0');
      expect(result.evidenceLevel, id).toBe('model_inferred');
      expect(result.diagnostics, id).toEqual([]);
      const observed = result.bypasses.map((bypass) => ({ caseId: id, bypass }));
      const labels = item.expected.map((bypass) => ({ caseId: id, bypass }));
      expect(score(observed, labels), id).toMatchObject({
        matches: labels.length,
        extras: 0,
        misses: 0,
      });
      actual.push(...observed);
      expected.push(...labels);
    }
    const totals = score(actual, expected);
    console.info('Classified lineage detours v1', totals);
    expect(totals).toEqual({ matches: 2, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('penalizes one wrong package identity and consumes each label only once', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'seeded')!;
    const labels = seeded.expected.map((bypass) => ({ caseId: seeded.id, bypass }));
    const actual = replay(seeded).bypasses.map((bypass) => ({ caseId: seeded.id, bypass }));
    const changed = labels.map(({ caseId, bypass }) => ({
      caseId,
      bypass: { ...bypass, sourceId: 'source.frost.raw.orders' },
    }));
    expect(score(actual, changed)).toEqual({
      matches: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...actual, ...actual], labels)).toEqual({
      matches: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('checks unsupported inputs separately without counting them as clean', () => {
    expect(corpus.unsupported.map(({ id }) => id)).toEqual([
      'unresolved-head',
      'partial-classification',
    ]);
    for (const item of corpus.unsupported) {
      const result = replay(
        item,
        corpus.classifications.map((record) =>
          record.sourceId === item.incompleteSource ? { ...record, complete: false } : record,
        ),
      );
      expect(result.bypasses, item.id).toEqual([]);
      expect(item.diagnostics.length, item.id).toBeGreaterThan(0);
      expect(result.diagnostics, item.id).toEqual(item.diagnostics);
    }
  });
});
