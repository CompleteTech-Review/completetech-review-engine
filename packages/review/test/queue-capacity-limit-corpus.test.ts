import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewQueueCapacity } from '../src/queue-capacity-review.js';

type Label = {
  queue: { scope: string; name: string };
  revision: string;
  code: string;
  file: string;
  line?: number;
  evidenceLevel: 'model_inferred';
};
type Case = {
  id: string;
  headSha: string;
  settings: Parameters<typeof reviewQueueCapacity>[0] extends never ? never : unknown[];
  limits: unknown[];
  expected: Label[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const requiredCases = [
  'same-name-scopes-at-limit',
  'same-name-scopes-one-unit-over',
  'unbounded-and-repaired-revision',
  'repaired-revision-at-limit',
  'missing-unknown-and-genuine-excess',
] as const;
const path = new URL(
  '../../../fixtures/evaluation/queue-capacity-limit-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { cases: Case[] };
const cases = corpus.cases;

function identity(item: Label) {
  return JSON.stringify([
    item.queue.scope,
    item.queue.name,
    item.revision,
    item.code,
    item.file,
    item.line ?? null,
    item.evidenceLevel,
  ]);
}

function score(expected: Label[], actual: Label[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) falsePositives++;
    else {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 1,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
  };
}

function evaluate(entries: Case[]) {
  if (entries.length === 0) throw new Error('Empty corpus');
  const ids = entries.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }

  const expected: Label[] = [];
  const actual: Label[] = [];
  for (const entry of entries) {
    expected.push(
      ...entry.expected.map((label) => ({ ...label, file: `${entry.id}:${label.file}` })),
    );
    actual.push(
      ...reviewQueueCapacity({
        headSha: entry.headSha,
        settings: entry.settings,
        limits: entry.limits,
      }).observations.map((observation) => ({
        queue: observation.queue,
        revision: observation.revision,
        code: observation.code,
        file: `${entry.id}:${observation.file}`,
        ...(observation.line === undefined ? {} : { line: observation.line }),
        evidenceLevel: observation.evidenceLevel,
      })),
    );
  }
  return score(expected, actual);
}

describe('review queue capacity limit corpus v1', () => {
  it('matches independently authored labels one to one by case, scope, name, revision, code, location and evidence', () => {
    const result = evaluate(cases);
    console.info('Queue capacity limit corpus score:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps attribution stable when settings are permuted independently of limits', () => {
    const permuted = cases.map((entry) =>
      entry.id === 'same-name-scopes-one-unit-over'
        ? { ...entry, settings: [...entry.settings].reverse() }
        : entry,
    );
    expect(evaluate(cases)).toEqual(evaluate(permuted));
  });

  it('counts wrong labels and duplicate observations against the score', () => {
    const changed = structuredClone(cases);
    changed[1]!.expected[0]!.queue.scope = 'identity';
    expect(evaluate(changed)).toMatchObject({ falsePositives: 1, misses: 1 });

    const label = cases[1]!.expected[0]!;
    expect(score([label], [label, label])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('rejects incompatible units and mixed revisions outside the scored population', () => {
    const base = cases[0]!;
    const setting = base.settings[0] as Record<string, unknown>;
    const capacity = setting.capacity as Record<string, unknown>;
    const incompatible = structuredClone(base);
    const incompatibleSetting = incompatible.settings[0] as Record<string, unknown>;
    incompatibleSetting.capacity = { ...capacity, unit: 'workers' };
    expect(() =>
      reviewQueueCapacity({
        headSha: incompatible.headSha,
        settings: incompatible.settings,
        limits: incompatible.limits,
      }),
    ).toThrow(/inconsistent units/);

    const mixed = structuredClone(base);
    const mixedLimit = mixed.limits[0] as Record<string, unknown>;
    mixedLimit.revision = 'queues@other';
    expect(() =>
      reviewQueueCapacity({
        headSha: mixed.headSha,
        settings: mixed.settings,
        limits: mixed.limits,
      }),
    ).toThrow(/mixed revisions/);
  });
});
