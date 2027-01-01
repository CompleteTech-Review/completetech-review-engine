import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareGoImportCycles, type GoImportRevision } from '../src/go-import-graph.js';

type Component = {
  status?: 'new' | 'existing';
  modules: string[];
  witness: string[];
};
type CorpusCase = {
  id: string;
  description: string;
  input: { base: GoImportRevision; head: GoImportRevision };
  expected: { components?: Component[]; defects: Component[]; uncertainty?: 'inconclusive' };
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};
type Defect = { caseId: string; modules: string[]; witness: string[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/go-cycle-corpus-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('go-cycle-corpus-v1');
  expect(corpus.checkerVersion).toBe('1.0.0');
  expect(corpus.cases.length).toBeGreaterThan(0);
  const ids = corpus.cases.map(({ id }) => id);
  expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
  return corpus;
}

function exactScore(expected: readonly Defect[], actual: readonly Defect[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => JSON.stringify(label) === JSON.stringify(item));
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function shuffled(revision: GoImportRevision): GoImportRevision {
  return {
    ...revision,
    inventory: {
      ...revision.inventory,
      packages: [...revision.inventory.packages].reverse().map((pkg) => ({
        ...pkg,
        imports: [...pkg.imports].reverse(),
      })),
    },
    inScope: [...revision.inScope].reverse(),
    externalDependencies: [...revision.externalDependencies].reverse(),
  };
}

function verifyWitness(revision: GoImportRevision, component: Component): void {
  expect(component.witness.length).toBeGreaterThan(1);
  expect(component.witness[0]).toBe(component.witness.at(-1));
  expect(new Set(component.witness.slice(0, -1)).size).toBe(component.modules.length);
  expect([...component.witness.slice(0, -1)].sort()).toEqual([...component.modules].sort());
  const packages = new Map(revision.inventory.packages.map((pkg) => [pkg.importPath, pkg]));
  for (let index = 0; index < component.witness.length - 1; index += 1) {
    const from = component.witness[index]!;
    const to = component.witness[index + 1]!;
    expect(packages.get(from)?.imports).toContain(to);
  }
}

describe('Go cycle corpus v1', () => {
  it('replays every case against separate labels and scores new components once', () => {
    const corpus = loadCorpus();
    const expected: Defect[] = [];
    const actual: Defect[] = [];
    const unscored: string[] = [];

    for (const entry of corpus.cases) {
      const result = compareGoImportCycles(entry.input);
      const reordered = compareGoImportCycles({
        base: shuffled(entry.input.base),
        head: shuffled(entry.input.head),
      });
      expect(reordered).toEqual(result);

      if (entry.expected.uncertainty === 'inconclusive') {
        unscored.push(entry.id);
        expect(result.status, entry.id).toBe('inconclusive');
        continue;
      }

      expect(result.status, entry.id).toBe('complete');
      if (result.status !== 'complete') continue;
      const components = result.cycles.map(({ status, modules, witness }) => ({
        status,
        modules: [...modules],
        witness: [...witness],
      }));
      expect(components, entry.id).toEqual(entry.expected.components ?? []);
      for (const component of components) verifyWitness(entry.input.head, component);
      expected.push(...entry.expected.defects.map((item) => ({ caseId: entry.id, ...item })));
      actual.push(
        ...components
          .filter((component) => component.status === 'new')
          .map(({ modules, witness }) => ({ caseId: entry.id, modules, witness })),
      );
    }

    const score = exactScore(expected, actual);
    console.info('go-cycle-corpus-v1 scores', { ...score, unscored });
    expect(unscored).toEqual(['unresolved-import-inconclusive', 'package-error-inconclusive']);
    expect(score).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a perturbed component label', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(({ id }) => id === 'seeded-cycle-beside-existing');
    expect(entry).toBeDefined();
    const expected = entry!.expected.defects.map((item) => ({ caseId: entry!.id, ...item }));
    const wrong: Defect[] = expected.map((item) => ({
      ...item,
      modules: ['example/c', 'example/x'],
    }));
    expect(exactScore(expected, wrong)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
