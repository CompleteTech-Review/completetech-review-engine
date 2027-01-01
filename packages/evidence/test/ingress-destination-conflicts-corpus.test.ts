import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectHelmIngressRouteCollisions } from '../src/helm-ingress-route-collisions.js';

type Collision = ReturnType<typeof inspectHelmIngressRouteCollisions>['collisions'][number];
type CorpusCase = {
  id: string;
  score: boolean;
  input: Parameters<typeof inspectHelmIngressRouteCollisions>[0];
  expected: Collision[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/ingress-destination-conflicts-v1/corpus.json',
    import.meta.url,
  ),
);
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

function score(expected: readonly Collision[], actual: readonly Collision[]) {
  const remaining = expected.map(canonical);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(canonical(item));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('Ingress destination conflict corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };

  it('exactly matches every independently labeled case and scores cases and witnesses', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'named-and-numbered-destinations',
        'preexisting-pair-and-new-competitor',
        'separate-classes',
        'sibling-namespaces',
      ].sort(),
    );
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: Collision[] = [];
    const actual: Collision[] = [];
    for (const example of corpus.cases) {
      const result = inspectHelmIngressRouteCollisions(example.input).collisions;
      expect(result, example.id).toEqual(example.expected);
      if (example.score) {
        expected.push(...example.expected);
        actual.push(...result);
      }
    }

    const measured = score(expected, actual);
    console.info('Ingress destination conflict corpus scores', measured);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a changed witness as one extra and one miss', () => {
    const example = corpus.cases.find(({ id }) => id === 'named-and-numbered-destinations')!;
    const actual = inspectHelmIngressRouteCollisions(example.input).collisions;
    const changed = structuredClone(example.expected);
    const first = changed[0]!;
    changed[0] = {
      ...first,
      sources: [{ ...first.sources[0], path: 'templates/wrong-location.yaml' }, first.sources[1]],
    };
    expect(score(changed, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
