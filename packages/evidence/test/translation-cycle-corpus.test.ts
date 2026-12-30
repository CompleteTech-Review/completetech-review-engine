import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeI18nextNestingCycles,
  type I18nextNestingCycleInput,
  type I18nextResourceKey,
} from '../src/i18next-nesting-cycles.js';

interface CycleLabel {
  keys: readonly I18nextResourceKey[];
}

interface Case {
  id: string;
  input: I18nextNestingCycleInput;
  expected?: CycleLabel[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/translation-cycle-corpus-v1/', import.meta.url),
);
const caseFiles = ['clean-copy.json', 'clean-settings.json', 'corrected.json', 'seeded.json'];
const keyId = (key: I18nextResourceKey) => JSON.stringify([key.locale, key.namespace, key.keyPath]);
const componentId = (keys: readonly I18nextResourceKey[]) => JSON.stringify(keys.map(keyId).sort());

function score(actual: readonly CycleLabel[], expected: readonly CycleLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const cycle of actual) {
    const index = remaining.findIndex(
      (label) => componentId(label.keys) === componentId(cycle.keys),
    );
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function loadCases(): Case[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual([...caseFiles].sort());
  expect(files.length).toBeGreaterThan(0);
  const cases = files.map(
    (name) => JSON.parse(readFileSync(`${directory}/${name}`, 'utf8')) as Case,
  );
  const ids = cases.map((item) => item.id);
  expect(ids.every((id) => typeof id === 'string' && id.trim().length > 0)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
  return cases;
}

function expectRealWitnesses(
  input: I18nextNestingCycleInput,
  cycles: readonly { witness: readonly I18nextResourceKey[] }[],
) {
  const edges = new Set(
    input.edges.flatMap((edge) =>
      'to' in edge && edge.to ? [`${keyId(edge.from)}>${keyId(edge.to)}`] : [],
    ),
  );
  for (const cycle of cycles) {
    expect(cycle.witness.length).toBeGreaterThan(1);
    expect(keyId(cycle.witness[0]!)).toBe(keyId(cycle.witness.at(-1)!));
    for (let index = 0; index < cycle.witness.length - 1; index++) {
      expect(edges.has(`${keyId(cycle.witness[index]!)}>${keyId(cycle.witness[index + 1]!)}`)).toBe(
        true,
      );
    }
  }
}

describe('LocaleGuard translation cycle corpus v1', () => {
  it('analyzes every versioned fixture, checks scoped labels and reports exact-match scores', () => {
    const cases = loadCases();
    const unscoredCases: string[] = [];
    let truePositives = 0;
    let falsePositives = 0;
    let misses = 0;

    for (const item of cases) {
      const result = analyzeI18nextNestingCycles(item.input);
      expect(result.status, item.id).toBe('checked');
      expectRealWitnesses(item.input, result.cycles);
      const permuted = analyzeI18nextNestingCycles({
        ...item.input,
        keys: [...item.input.keys].reverse(),
        edges: [...item.input.edges].reverse(),
      });
      expect(permuted, `${item.id}: input permutation changed the result`).toEqual(result);

      if (!item.expected) {
        unscoredCases.push(item.id);
        continue;
      }
      const caseScore = score(result.cycles, item.expected);
      truePositives += caseScore.truePositives;
      falsePositives += caseScore.falsePositives;
      misses += caseScore.misses;
      expect(caseScore.falsePositives, `${item.id}: unexpected cycle components`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing expected cycle components`).toBe(0);
    }

    const report = {
      truePositives,
      falsePositives,
      misses,
      precision:
        truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
      recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
      unscoredCases,
    };
    console.info(`translation cycle corpus: ${JSON.stringify(report)}`);
    expect(unscoredCases).toEqual([]);
    expect(report.precision).toBe(1);
    expect(report.recall).toBe(1);
  });

  it('detects a wrong fully scoped label and consumes exact matches once', () => {
    const item = loadCases().find((candidate) => candidate.id === 'translation-cycle-seeded');
    expect(item).toBeDefined();
    const actual = analyzeI18nextNestingCycles(item!.input).cycles;
    const wrongLabel = [{ keys: [{ ...item!.expected![0]!.keys[0]!, locale: 'fr' }] }];
    expect(score(actual.slice(0, 1), wrongLabel)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...actual, ...actual], item!.expected!)).toMatchObject({
      truePositives: item!.expected!.length,
      falsePositives: actual.length,
      misses: 0,
    });
  });
});
