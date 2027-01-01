import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertCollisions,
  type PrometheusAlertRuleDeclaration,
} from '../src/prometheus-alert-collisions.js';

type Rule = PrometheusAlertRuleDeclaration;
type Group = {
  source: string;
  alert: string;
  labels: Readonly<Record<string, string>>;
  declarationCount: number;
  locations: readonly { group: string; file: string; line: number }[];
  locationsTruncated: boolean;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/alert-collision-membership-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  base: Rule[];
  head: Rule[];
  expected: Group[];
  uncertain: { dynamic: Rule[]; incompleteStatus: 'incomplete' };
};

const complete = (rules: readonly Rule[]) => ({ status: 'complete' as const, rules });
const compare = (base: readonly Rule[], head: readonly Rule[]) =>
  comparePrometheusAlertCollisions({ base: complete(base), head: complete(head) });
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

function memberObservations(groups: readonly Group[]) {
  return groups.flatMap((group) =>
    group.locations.map((location) => ({
      source: group.source,
      alert: group.alert,
      labels: group.labels,
      location,
    })),
  );
}

function score(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...actual];
  let truePositives = 0;
  for (const item of expected) {
    const index = remaining.findIndex((candidate) => stable(candidate) === stable(item));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = remaining.length;
  const misses = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

describe('Prometheus alert collision membership evaluation corpus', () => {
  it('asserts complete ordered members for every reported group', () => {
    const result = compare(corpus.base, corpus.head);
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') throw new Error('complete fixture must be compared');

    expect(result.newCollisions).toEqual(corpus.expected);
    expect(memberObservations(result.newCollisions)).toHaveLength(6);
    expect(result.newCollisions.some((group) => group.alert === 'ExistingCollision')).toBe(false);
    expect(result.newCollisions.some((group) => group.alert === 'RecordingDecoy')).toBe(false);

    const observations = memberObservations(result.newCollisions);
    expect(score(memberObservations(corpus.expected), observations)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a nearby-member substitution as both a false positive and a miss', () => {
    const actual = memberObservations(corpus.expected);
    const changed = actual.map((member, index) =>
      index === 5
        ? { ...member, location: { ...member.location, file: 'rules/d-nearby.yml', line: 36 } }
        : member,
    );

    expect(score(memberObservations(corpus.expected), changed)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });

  it('keeps dynamic labels and incomplete inventories outside the known-score denominator', () => {
    const dynamic = compare(corpus.base, corpus.uncertain.dynamic);
    expect(dynamic).toMatchObject({
      status: 'uncertain',
      reason: 'dynamic_labels',
      newCollisions: [],
    });

    const incomplete = comparePrometheusAlertCollisions({
      base: { status: corpus.uncertain.incompleteStatus },
      head: complete(corpus.head),
    });
    expect(incomplete).toMatchObject({
      status: 'uncertain',
      reason: 'incomplete_inventory',
      unavailable: ['base'],
      newCollisions: [],
    });
    const uncertainResults = [dynamic, incomplete];
    expect(uncertainResults.every((result) => result.status === 'uncertain')).toBe(true);
    expect(uncertainResults).toHaveLength(2);
  });
});
