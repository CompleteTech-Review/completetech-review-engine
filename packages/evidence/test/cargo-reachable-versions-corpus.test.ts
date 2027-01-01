import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  detectCargoWorkspaceVersionSplits,
  type CargoVersionSplitMetadataInput,
  type CargoVersionSplitObservation,
  type CargoVersionSplitRecord,
  type CargoVersionSplitResult,
} from '../src/cargo-workspace-version-split.js';

type Case = {
  id: string;
  label: 'defect' | 'clean';
  changedMemberId: string;
  base: CargoVersionSplitMetadataInput;
  head: CargoVersionSplitMetadataInput;
  expected: Pick<CargoVersionSplitResult, 'preExistingSplitCount' | 'splits'>;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/cargo-reachable-versions-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };

function observation(metadata: CargoVersionSplitMetadataInput): CargoVersionSplitObservation {
  return {
    source: 'tool',
    trusted: true,
    selection: { target: 'x86_64-unknown-linux-gnu', features: [], noDefaultFeatures: false },
    metadata,
  };
}

function replay({ changedMemberId, base, head }: Case) {
  return detectCargoWorkspaceVersionSplits({
    changedMemberId,
    base: observation(base),
    head: observation(head),
  });
}

type Finding = { id: string; split: CargoVersionSplitRecord };

function score(expected: Finding[], actual: Finding[]) {
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index >= 0) remaining.splice(index, 1);
  }
  const misses = remaining.length;
  const truePositives = expected.length - misses;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('Cargo reachable versions corpus v1', () => {
  it('pins the two-member PR inventory and split counts', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, label, expected }) => [
        id,
        label,
        expected.splits.length,
        expected.preExistingSplitCount,
      ]),
    ).toEqual([
      ['split-blue', 'defect', 1, 0],
      ['split-green', 'defect', 1, 0],
      ['split-shortcut', 'defect', 1, 0],
      ['other-member-only', 'clean', 0, 0],
      ['already-split', 'clean', 0, 1],
      ['coordinated-upgrade', 'clean', 0, 0],
    ]);
    for (const { base, head, changedMemberId } of corpus.cases) {
      expect(base.workspace_members).toHaveLength(2);
      expect(base.workspace_members).toContain(changedMemberId);
      expect(head.workspace_members).toEqual(base.workspace_members);
    }
  });

  it.each(corpus.cases)('matches the complete comparison for $id', (pr) => {
    expect(replay(pr)).toStrictEqual({
      adapterVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      truncated: false,
      sourceAttribution: {
        base: { source: 'tool', trusted: true },
        head: { source: 'tool', trusted: true },
      },
      diagnostics: [],
      preExistingSplitCount: pr.expected.preExistingSplitCount,
      splits: pr.expected.splits,
    });
  });

  it('counts each exact split once in its own PR, including its package witnesses', () => {
    const expected = corpus.cases.flatMap(({ id, expected }) =>
      expected.splits.map((split) => ({ id, split })),
    );
    const actual = corpus.cases.flatMap((pr) =>
      replay(pr).splits.map((split) => ({ id: pr.id, split })),
    );
    const baseline = score(expected, actual);
    console.info('Cargo reachable versions scores', baseline);
    expect(baseline).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const blue = actual[0]!;
    const green = actual[1]!;
    const shortcut = actual[2]!;
    expect(score(expected, [...actual, blue])).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
    });
    expect(score(expected, actual.slice(1))).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });

    const oneWrong = {
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    };
    expect(score(expected, [blue, blue, shortcut])).toEqual(oneWrong);
    expect(score(expected, [{ ...blue, id: 'other-member-only' }, green, shortcut])).toEqual(
      oneWrong,
    );
    for (const other of [green, shortcut]) {
      expect(other.split.headVersions).toEqual(blue.split.headVersions);
      expect(score(expected, [{ ...blue, split: other.split }, green, shortcut])).toEqual(oneWrong);
    }
  });
});
