import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewCacheExpiry } from '../src/cache-expiry-coverage.js';

type Finding = { environment: string; resource: string; reason: string };
type Source = { file: string; line: number };
type CorpusCase = {
  id: string;
  description: string;
  settings: unknown[];
  requirements: unknown[];
  labels: {
    violations: Finding[];
    controls: Finding[];
    unavailable: Finding[];
    sourceAttribution: {
      environment: string;
      resource: string;
      setting: Source[];
      requirement: Source[];
    }[];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL('./fixtures/evaluation/cache-expiry-policy-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const violationCodes = new Set(['over-limit', 'expiry-disabled']);
const unavailableCodes = new Set([
  'missing-setting',
  'missing-requirement',
  'conflicting-settings',
  'conflicting-requirements',
  'expiry-not-comparable',
]);

function findingKey(finding: Finding): string {
  return JSON.stringify([finding.environment, finding.resource, finding.reason]);
}

function sameMultiset(expected: readonly Finding[], actual: readonly Finding[]): boolean {
  if (expected.length !== actual.length) return false;
  const remaining = new Map<string, number>();
  for (const finding of expected) {
    const key = findingKey(finding);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const finding of actual) {
    const key = findingKey(finding);
    const count = remaining.get(key) ?? 0;
    if (!count) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

function score(expected: readonly Finding[], actual: readonly Finding[]) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = findingKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const key = findingKey(item);
    const count = remaining.get(key) ?? 0;
    if (!count) falsePositives++;
    else {
      truePositives++;
      if (count === 1) remaining.delete(key);
      else remaining.set(key, count - 1);
    }
  }
  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return { truePositives, falsePositives, falseNegatives };
}

function attributionKey(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}

function replay(example: CorpusCase) {
  return reviewCacheExpiry({ settings: example.settings, requirements: example.requirements });
}

function sortedSources(sources: readonly Source[]): Source[] {
  return [...sources].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

describe('cache expiry policy fictional corpus', () => {
  it('matches independently authored violations, controls, unavailable cases and role-specific sources', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'finite-equality-and-environment-scope',
      'migration-disabled-expiry',
      'policy-conflict',
      'setting-absent',
      'staged-finite-shortened-requirement',
    ]);

    for (const example of corpus.cases) {
      const result = replay(example);
      const violations = result.observations
        .filter(({ code }) => violationCodes.has(code))
        .map(({ code, environment, resource }) => ({ environment, resource, reason: code }));
      const controls = result.observations
        .filter(({ code }) => code === 'at-limit')
        .map(({ code, environment, resource }) => ({ environment, resource, reason: code }));
      const unavailable = result.observations
        .filter(({ code }) => unavailableCodes.has(code))
        .map(({ code, environment, resource }) => ({ environment, resource, reason: code }));

      expect(sameMultiset(example.labels.violations, violations), `${example.id}: violations`).toBe(
        true,
      );
      expect(sameMultiset(example.labels.controls, controls), `${example.id}: controls`).toBe(true);
      expect(
        sameMultiset(example.labels.unavailable, unavailable),
        `${example.id}: unavailable evidence`,
      ).toBe(true);

      const labels = new Map(
        example.labels.sourceAttribution.map((item) => [
          attributionKey(item.environment, item.resource),
          item,
        ]),
      );
      expect(result.observations).toHaveLength(labels.size);
      for (const observation of result.observations) {
        const label = labels.get(attributionKey(observation.environment, observation.resource));
        expect(label, `${example.id}: source label exists`).toBeDefined();
        expect(
          sortedSources(
            observation.sources
              .filter(({ role }) => role === 'setting')
              .map(({ file, line }) => ({ file, line: line! })),
          ),
          `${example.id}: setting attribution`,
        ).toEqual(sortedSources(label!.setting));
        expect(
          sortedSources(
            observation.sources
              .filter(({ role }) => role === 'requirement')
              .map(({ file, line }) => ({ file, line: line! })),
          ),
          `${example.id}: policy attribution`,
        ).toEqual(sortedSources(label!.requirement));
      }
    }
  });

  it('records measured violation counts and keeps unavailable evidence outside the denominator', () => {
    const measured = corpus.cases.flatMap((example) => example.labels.violations);
    const observed = corpus.cases.flatMap((example) =>
      replay(example)
        .observations.filter(({ code }) => violationCodes.has(code))
        .map(({ code, environment, resource }) => ({ environment, resource, reason: code })),
    );
    const counts = score(measured, observed);
    expect(counts).toEqual({ truePositives: 3, falsePositives: 0, falseNegatives: 0 });
    expect({
      precision: counts.truePositives / (counts.truePositives + counts.falsePositives),
      recall: counts.truePositives / (counts.truePositives + counts.falseNegatives),
      unavailableCount: corpus.cases.reduce(
        (sum, example) => sum + example.labels.unavailable.length,
        0,
      ),
      controlCount: corpus.cases.reduce((sum, example) => sum + example.labels.controls.length, 0),
    }).toEqual({ precision: 1, recall: 1, unavailableCount: 2, controlCount: 1 });
  });

  it('turns a perturbed label into one miss and one extra result', () => {
    const example = corpus.cases.find(({ id }) => id === 'staged-finite-shortened-requirement')!;
    const observed = replay(example)
      .observations.filter(({ code }) => violationCodes.has(code))
      .map(({ code, environment, resource }) => ({ environment, resource, reason: code }));
    const perturbed = [{ ...example.labels.violations[0]!, environment: 'staging' }];
    expect(score(perturbed, observed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});
