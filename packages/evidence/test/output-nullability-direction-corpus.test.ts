import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareModelOutputNullability } from '../src/model-output-nullability.js';

type Direction = 'became-nullable' | 'became-non-nullable';
interface Label {
  readonly code: Direction;
  readonly property: string;
}
interface CorpusCase {
  readonly id: string;
  readonly reverseOf?: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly expected: readonly Label[];
  readonly expectedStatus?: 'inconclusive';
}
interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

const corpus = JSON.parse(
  readFileSync(
    resolve(
      import.meta.dirname,
      '../../../fixtures/evaluation/output-nullability-direction-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as Corpus;

function properties(schema: unknown): Record<string, { type: unknown }> {
  if (
    typeof schema !== 'object' ||
    schema === null ||
    !('properties' in schema) ||
    typeof schema.properties !== 'object' ||
    schema.properties === null
  )
    throw new Error('supported case must have object properties');
  return schema.properties as Record<string, { type: unknown }>;
}

function admitsNull(type: unknown): boolean {
  if (type === 'null') return true;
  return Array.isArray(type) && type.length === 2 && type.includes('null');
}

function deriveLabels(before: unknown, after: unknown): Label[] {
  const oldProperties = properties(before);
  const newProperties = properties(after);
  return Object.keys(oldProperties)
    .filter((property) => Object.hasOwn(newProperties, property))
    .flatMap((property) => {
      const wasNullable = admitsNull(oldProperties[property]!.type);
      const isNullable = admitsNull(newProperties[property]!.type);
      if (wasNullable === isNullable) return [];
      const code: Direction = isNullable ? 'became-nullable' : 'became-non-nullable';
      return [
        {
          property,
          code,
        },
      ];
    })
    .sort((a, b) => a.property.localeCompare(b.property));
}

function score(
  actual: readonly { caseId: string; label: Label }[],
  expected: readonly { caseId: string; label: Label }[],
) {
  const remaining = new Map<string, number>();
  const key = (caseId: string, label: Label) =>
    JSON.stringify([caseId, label.property, label.code]);
  for (const item of expected) {
    const labelKey = key(item.caseId, item.label);
    remaining.set(labelKey, (remaining.get(labelKey) ?? 0) + 1);
  }
  let truePositives = 0;
  for (const item of actual) {
    const labelKey = key(item.caseId, item.label);
    const count = remaining.get(labelKey) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(labelKey, count - 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ModelGuard output nullability direction corpus v1', () => {
  it('checks independently derived labels, exact diagnostics and one-to-one scores', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
    const actual: { caseId: string; label: Label }[] = [];
    const expected: { caseId: string; label: Label }[] = [];
    const unresolved: string[] = [];

    for (const item of corpus.cases) {
      const result = compareModelOutputNullability(item.before, item.after);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (item.expectedStatus === 'inconclusive') {
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, item.id).toEqual([]);
        unresolved.push(item.id);
        continue;
      }

      expect(result.status, item.id).toBe('complete');
      const independentlyDerived = deriveLabels(item.before, item.after);
      expect(item.expected, `${item.id}: fixture labels disagree with null admission`).toEqual(
        independentlyDerived,
      );
      const labels = result.diagnostics.map((diagnostic) => {
        expect(diagnostic).toHaveProperty('property');
        if (!('property' in diagnostic)) throw new Error('complete diagnostic must name property');
        expect(diagnostic.evidenceLevel).toBe('model_inferred');
        return { property: diagnostic.property, code: diagnostic.code };
      });
      expect(labels, item.id).toEqual(item.expected);
      actual.push(...labels.map((label) => ({ caseId: item.id, label })));
      expected.push(...item.expected.map((label) => ({ caseId: item.id, label })));
    }

    expect(score(actual, expected)).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unresolved).toEqual(['unsupported-schema-composition']);
  });

  it('reverses every supported pair direction and keeps quiet properties quiet', () => {
    const byId = new Map(corpus.cases.map((item) => [item.id, item]));
    for (const item of corpus.cases) {
      if (!item.reverseOf || item.id.localeCompare(item.reverseOf) > 0) continue;
      const reverse = byId.get(item.reverseOf);
      expect(reverse, item.id).toBeDefined();
      expect(reverse?.reverseOf, item.id).toBe(item.id);
      expect(item.expectedStatus, item.id).toBeUndefined();
      expect(reverse?.expectedStatus, item.id).toBeUndefined();
      const opposite = item.expected.map(({ code, property }) => ({
        property,
        code: code === 'became-nullable' ? 'became-non-nullable' : 'became-nullable',
      }));
      expect(reverse?.expected, item.id).toEqual(opposite);
      expect(deriveLabels(reverse!.before, reverse!.after), reverse!.id).toEqual(opposite);
    }
    expect(corpus.cases.filter(({ reverseOf }) => reverseOf)).toHaveLength(10);
  });
});
