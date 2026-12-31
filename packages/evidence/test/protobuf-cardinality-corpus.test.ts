import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffProtobufFieldCardinality } from '../src/protobuf-field-cardinality.js';

type Diagnostic = ReturnType<typeof diffProtobufFieldCardinality>['diagnostics'][number];
type Case = {
  id: string;
  input: Parameters<typeof diffProtobufFieldCardinality>[0];
  expected: Diagnostic[];
  score?: boolean;
  malformed?: boolean;
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/protobuf-cardinality-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedIds = [
  'rename-preserves-cardinality',
  'proto2-required-to-optional',
  'same-number-different-qualified-messages',
  'excluded-descriptor-shapes',
  'corrected-head',
  'incomplete-inventory-outside-score',
  'incomplete-message-outside-score',
  'malformed-duplicate-number',
];
const key = (item: unknown) => JSON.stringify(item);

function score(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const withoutSources = (items: readonly Diagnostic[]) =>
  items.map((item) => {
    const observation = { ...item } as Record<string, unknown>;
    delete observation.beforeSource;
    delete observation.afterSource;
    delete observation.source;
    return observation;
  });
const sources = (items: readonly Diagnostic[]) =>
  items.flatMap((item) => {
    if (!('code' in item) || item.code !== 'changed-field-cardinality') return [];
    return [
      {
        fullName: item.fullName,
        fieldNumber: item.fieldNumber,
        ...(item.beforeSource ? { beforeSource: item.beforeSource } : {}),
        ...(item.afterSource ? { afterSource: item.afterSource } : {}),
      },
    ];
  });
const expectedSources = (items: readonly Diagnostic[]) =>
  items.flatMap((item) => {
    if (!('code' in item) || item.code !== 'changed-field-cardinality') return [];
    return [
      {
        fullName: item.fullName,
        fieldNumber: item.fieldNumber,
        ...(item.beforeSource ? { beforeSource: item.beforeSource } : {}),
        ...(item.afterSource ? { afterSource: item.afterSource } : {}),
      },
    ];
  });

const shuffled = <T>(items: readonly T[]): T[] => [...items].reverse();

describe('ReleaseGuard protobuf cardinality corpus v1', () => {
  it('scores complete cases one to one, checks sources and evidence ceiling, and excludes unavailable inputs', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: Diagnostic[] = [];
    const actual: Diagnostic[] = [];
    const expectedRefs: ReturnType<typeof expectedSources> = [];
    const actualRefs: ReturnType<typeof sources> = [];
    let unavailable = 0;
    let malformed = 0;
    for (const item of corpus.cases) {
      if (item.malformed) {
        expect(() => diffProtobufFieldCardinality(item.input), item.id).toThrow(
          'invalid normalized input',
        );
        malformed++;
        continue;
      }
      const result = diffProtobufFieldCardinality(item.input);
      const comparable = item.score !== false;
      expect(result.status === 'inconclusive', `${item.id}: status`).toBe(!comparable);
      expect(result.diagnostics.every((entry) => entry.evidenceLevel === 'static_tool')).toBe(true);
      expect(
        score(withoutSources(item.expected), withoutSources(result.diagnostics)).extras,
        item.id,
      ).toBe(0);
      expect(
        score(withoutSources(item.expected), withoutSources(result.diagnostics)).misses,
        item.id,
      ).toBe(0);
      if (!comparable) {
        unavailable++;
        continue;
      }
      expected.push(...item.expected);
      actual.push(...result.diagnostics);
      expectedRefs.push(...expectedSources(item.expected));
      actualRefs.push(...sources(result.diagnostics));
    }

    expect(score(withoutSources(expected), withoutSources(actual))).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expectedRefs, actualRefs)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toBe(2);
    expect(malformed).toBe(1);

    const first = corpus.cases[0]!;
    expect(
      diffProtobufFieldCardinality({
        before: {
          ...first.input.before,
          messages: shuffled(first.input.before.messages).map((msg) => ({
            ...msg,
            fields: shuffled(msg.fields),
          })),
        },
        after: {
          ...first.input.after,
          messages: shuffled(first.input.after.messages).map((msg) => ({
            ...msg,
            fields: shuffled(msg.fields),
          })),
        },
      }),
    ).toEqual(diffProtobufFieldCardinality(first.input));

    const label = withoutSources([expected[0]!])[0]!;
    expect(score([label], [{ ...label, fieldName: 'wrong_name' }])).toMatchObject({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([label], [label, label])).toMatchObject({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
