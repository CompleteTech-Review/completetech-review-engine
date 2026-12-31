import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareReleaseSubpathTargetCollisions,
  type ReleaseSubpathTargetCollisionDiagnostic as Collision,
  type ReleaseSubpathTargetCollisionInput as Input,
} from '../src/release-subpath-target-collisions.js';

type CorpusCase = {
  id: string;
  kind: 'seeded' | 'clean';
  input: Input;
  expected: Collision[];
};
type Observation = { caseId: string; collision: Collision };

const path = new URL(
  '../../../fixtures/evaluation/subpath-alias-convergence-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };

function partition<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

// Start from the old alias sets. A set may split, so only its members reaching
// a particular destination contribute to that destination's partition.
function deriveCollisions({ before, after }: Input): Collision[] {
  const retained = before.resolutions.flatMap(
    ({ packageName, profile, subpath, status, target }) => {
      if (status !== 'resolved' || !target) return [];
      const next = after.resolutions.find(
        (row) =>
          row.packageName === packageName && row.profile === profile && row.subpath === subpath,
      );
      if (next?.status !== 'resolved' || !next.target) return [];
      return [
        {
          packageName,
          profile,
          subpath,
          beforeTarget: target,
          target: next.target,
          source: next.source,
        },
      ];
    },
  );

  const result: Collision[] = [];
  const scopes = partition(retained, (row) => JSON.stringify([row.packageName, row.profile]));
  for (const rows of scopes.values()) {
    const prior = partition(rows, (row) => row.beforeTarget);
    const destinations = [...prior].flatMap(([beforeTarget, aliases]) =>
      [...partition(aliases, (row) => row.target)].map(([target, members]) => ({
        beforeTarget,
        target,
        members,
      })),
    );
    for (const [target, parts] of partition(destinations, (part) => part.target)) {
      if (parts.length < 2) continue;
      const { packageName, profile } = rows[0]!;
      const subpaths = parts.flatMap(({ members }) =>
        members.map(({ subpath, beforeTarget, source }) => ({ subpath, beforeTarget, source })),
      );
      result.push({
        packageName,
        profile,
        target,
        previousTargets: parts.map((part) => part.beforeTarget).sort(),
        subpaths: subpaths.sort((a, b) =>
          a.subpath < b.subpath ? -1 : a.subpath > b.subpath ? 1 : 0,
        ),
      });
    }
  }
  return result;
}

function score(expected: Observation[], actual: Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const labels = corpus.cases.flatMap(({ id, expected }) =>
  expected.map((collision) => ({ caseId: id, collision })),
);

function replay() {
  return corpus.cases.flatMap(({ id, input }) =>
    compareReleaseSubpathTargetCollisions(input).diagnostics.map((collision) => ({
      caseId: id,
      collision,
    })),
  );
}

describe('subpath alias convergence corpus v1', () => {
  it('checks the hand labels against retained prior partitions before replay', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, kind, expected }) => [id, kind, expected.length])).toEqual([
      ['import-only-merge', 'seeded', 1],
      ['browser-merge-with-split-alias', 'seeded', 1],
      ['unchanged-aliases', 'clean', 0],
      ['separate-packages', 'clean', 0],
    ]);
    for (const { id, input, expected } of corpus.cases) {
      expect(deriveCollisions(input), id).toStrictEqual(expected);
    }
  });

  it.each(corpus.cases)(
    'preserves exact groups and after sources for $id',
    ({ input, expected }) => {
      const result = compareReleaseSubpathTargetCollisions(input);
      expect(result.conclusive).toBe(true);
      expect(result.diagnostics).toStrictEqual(expected);
      expect(
        compareReleaseSubpathTargetCollisions({
          before: { ...input.before, resolutions: [...input.before.resolutions].reverse() },
          after: { ...input.after, resolutions: [...input.after.resolutions].reverse() },
        }),
      ).toStrictEqual(result);
    },
  );

  it('scores each complete case-scoped group once', () => {
    const actual = replay();
    const totals = score(labels, actual);
    console.info('Subpath alias convergence v1', totals);
    expect(totals).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(labels, [...actual, actual[0]!])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });

  it.each(['source', 'beforeTarget'] as const)('penalizes swapped %s attribution', (field) => {
    const [first, ...rest] = replay();
    if (!first) throw new Error('Expected a collision to scramble');
    const { subpaths } = first.collision;
    const scrambled = subpaths.map((member, index) =>
      index < 2 ? { ...member, [field]: subpaths[1 - index]![field] } : member,
    );
    const changed = { ...first, collision: { ...first.collision, subpaths: scrambled } };
    expect(score(labels, [changed, ...rest])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
