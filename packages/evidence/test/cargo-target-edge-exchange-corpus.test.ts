import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type {
  CargoDependencyKind,
  CargoFeatureEdgeObservation,
  CargoFeatureMetadataDep,
  CargoPackageCorrespondence,
} from '../src/cargo-feature-edges.js';
import {
  detectCargoTargetEdgeDrift,
  type CargoTargetEdgeDriftRecord,
} from '../src/cargo-target-edge-drift.js';

type Cell = 'lost' | 'retained' | 'gained' | 'absent';
type Row = {
  from: string;
  to: string;
  kind: CargoDependencyKind;
  classification: 'shrunk' | 'removed' | 'unchanged' | 'expanded';
  cells: Cell[];
};
type Snapshots = Record<
  string,
  Required<Pick<CargoFeatureMetadataDep, 'name' | 'pkg' | 'dep_kinds'>>[]
>;
type Case = {
  id: string;
  label: 'seeded' | 'clean';
  base: Snapshots;
  head: Snapshots;
  matrix: Row[];
};
type Observation = CargoTargetEdgeDriftRecord & {
  caseId: string;
  classification: 'shrunk' | 'removed';
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/cargo-target-edge-exchange-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  schemaVersion: number;
  corpusId: string;
  targets: string[];
  correspondence: Required<CargoPackageCorrespondence>[];
  cases: Case[];
};
const { targets, correspondence, cases } = corpus;

function identity(name: string) {
  return correspondence.find(({ canonicalId }) => canonicalId === name)!;
}

// Only the raw per-target dependency lists feed the detector. The matrix stays separate.
function snapshots(item: Case, side: 'base' | 'head'): CargoFeatureEdgeObservation[] {
  const key = side === 'base' ? 'basePackageId' : 'headPackageId';
  const app = identity('app')[key];
  return Object.entries(item[side]).map(([target, deps]) => {
    const packages = correspondence
      .filter((pkg) => pkg[key] === app || deps.some((dep) => dep.pkg === pkg[key]))
      .map((pkg) => ({ id: pkg[key], name: pkg.canonicalId }));
    return {
      source: 'tool',
      trusted: true,
      selection: { target, features: [], noDefaultFeatures: false },
      metadata: {
        packages,
        workspace_members: [app],
        resolve: { nodes: packages.map(({ id }) => ({ id, deps: id === app ? deps : [] })) },
      },
    };
  });
}

function expected(item: Case): Observation[] {
  return item.matrix.flatMap(({ from, to, kind, classification, cells }) => {
    if (classification === 'unchanged' || classification === 'expanded') return [];
    const select = (...states: Cell[]) => targets.filter((_, i) => states.includes(cells[i]!));
    const ids = (key: 'basePackageId' | 'headPackageId') => ({
      from: identity(from)[key],
      to: identity(to)[key],
    });
    return [
      {
        caseId: item.id,
        classification,
        from,
        to,
        kind,
        baseTargets: select('retained', 'lost'),
        headTargets: select('retained', 'gained'),
        retainedTargets: select('retained'),
        lostTargets: select('lost'),
        gainedTargets: select('gained'),
        basePackageIds: ids('basePackageId'),
        ...(classification === 'shrunk' ? { headPackageIds: ids('headPackageId') } : {}),
      },
    ];
  });
}

function replay(item: Case): Observation[] {
  const { shrunk, removed, ...status } = detectCargoTargetEdgeDrift({
    targets,
    correspondence,
    base: snapshots(item, 'base'),
    head: snapshots(item, 'head'),
  });
  expect(status, item.id).toStrictEqual({
    adapterVersion: '1.0.0',
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    targets,
    diagnostics: [],
  });
  return [
    ...shrunk.map((edge) => ({ caseId: item.id, classification: 'shrunk' as const, ...edge })),
    ...removed.map((edge) => ({ caseId: item.id, classification: 'removed' as const, ...edge })),
  ];
}

function score(labels: Observation[], observed: Observation[]) {
  const unmatched = [...labels];
  for (const record of observed) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, record));
    if (index >= 0) unmatched.splice(index, 1);
  }
  const truePositives = labels.length - unmatched.length;
  return {
    truePositives,
    falsePositives: observed.length - truePositives,
    misses: unmatched.length,
    precision: observed.length ? truePositives / observed.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

describe('Cargo target edge exchange corpus v1', () => {
  it('pins the seeded cases and clean controls', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('cargo-target-edge-exchange-corpus-v1');
    expect(cases.map(({ id, label }) => [id, label])).toEqual([
      ['package-exchange', 'seeded'],
      ['loss-removal-and-rename', 'seeded'],
      ['same-package-kind-exchange', 'seeded'],
      ['alias-only', 'clean'],
      ['gain-only', 'clean'],
    ]);
    const alias = cases.find(({ id }) => id === 'alias-only')!;
    const imports = (side: Snapshots) =>
      Object.values(side)
        .flat()
        .map(({ name }) => name);
    expect(imports(alias.base)).toEqual(['old_codec', 'old_codec']);
    expect(imports(alias.head)).toEqual(['new_codec', 'new_codec']);
  });

  it.each(cases)('checks every input cell and exact drift record for $id', (item) => {
    for (const row of item.matrix) {
      expect(row.cells).toHaveLength(targets.length);
      expect(row.from).toBe('app');
    }
    for (const side of ['base', 'head'] as const) {
      expect(Object.keys(item[side]).sort()).toEqual(targets);
      const key = side === 'base' ? 'basePackageId' : 'headPackageId';
      const change = side === 'base' ? 'lost' : 'gained';
      targets.forEach((target, i) => {
        const labeled = item.matrix
          .filter(({ cells }) => cells[i] === 'retained' || cells[i] === change)
          .map(({ to, kind }) => [identity(to)[key], kind]);
        const raw = item[side][target]!.flatMap(({ pkg, dep_kinds }) =>
          dep_kinds.map(({ kind }) => [pkg, kind ?? 'normal']),
        );
        expect(raw.sort(), `${side} ${target}`).toEqual(labeled.sort());
      });
    }
    const labels = expected(item);
    expect(labels.length === 0).toBe(item.label === 'clean');
    expect(replay(item)).toStrictEqual(labels);
  });

  it.each(['package-exchange', 'same-package-kind-exchange'])(
    'keeps counts constant but penalizes swapped attribution in %s',
    (caseId) => {
      const item = cases.find(({ id }) => id === caseId)!;
      const counts = (side: Snapshots) =>
        targets.map((target) => side[target]!.flatMap(({ dep_kinds }) => dep_kinds).length);
      expect(counts(item.base)).toEqual([2, 1, 1]);
      expect(counts(item.head)).toEqual([2, 1, 1]);

      const labels = cases.flatMap(expected);
      const observed = cases.flatMap(replay);
      const pair = observed.filter((record) => record.caseId === caseId);
      expect(pair).toHaveLength(2);
      const [left, right] = pair as [Observation, Observation];
      expect(left.lostTargets).toEqual(right.gainedTargets);
      expect(right.lostTargets).toEqual(left.gainedTargets);
      expect(left.retainedTargets).toEqual(right.retainedTargets);

      // Keep both identities and the entire set of target histories, but pair them incorrectly.
      const scrambled = observed.map((record) => {
        if (record.caseId !== caseId) return record;
        const other = record === left ? right : left;
        return {
          ...record,
          baseTargets: other.baseTargets,
          headTargets: other.headTargets,
          retainedTargets: other.retainedTargets,
          lostTargets: other.lostTargets,
          gainedTargets: other.gainedTargets,
        };
      });
      expect(score(labels, scrambled)).toEqual({
        truePositives: 4,
        falsePositives: 2,
        misses: 2,
        precision: 4 / 6,
        recall: 4 / 6,
      });
    },
  );

  it('scores all cases one to one and charges a repeated observation as an extra', () => {
    const labels = cases.flatMap(expected);
    const observed = cases.flatMap(replay);
    expect(score(labels, observed)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(labels, [...observed, observed[0]!])).toEqual({
      truePositives: 6,
      falsePositives: 1,
      misses: 0,
      precision: 6 / 7,
      recall: 1,
    });
  });
});
