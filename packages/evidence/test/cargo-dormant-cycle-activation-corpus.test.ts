import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyzeCargoFeatureCycleReachability,
  type CargoFeatureCycleDiagnostic,
  type CargoFeatureCycleGroup,
  type CargoFeatureCycleSnapshot,
  type CargoFeatureReference,
} from '../src/cargo-feature-cycle-reachability.js';

type Edge = [string, string];
type Graph = { roots: string[]; edges: Edge[] };
type Label = { status: CargoFeatureCycleGroup['status']; members: string[]; witness: string[] };
type Example = {
  id: string;
  base: string;
  head: string;
  label: 'positive' | 'clean';
  groups: Label[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/cargo-dormant-cycle-activation-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  schemaVersion: number;
  corpusId: string;
  adapterVersion: string;
  workspace: CargoFeatureCycleSnapshot['workspace'];
  fixedEdges: Edge[];
  bridge: Edge;
  blueReturn: Edge;
  snapshots: Record<string, { roots: string[]; linked: boolean; openBlue?: boolean }>;
  cases: Example[];
  unsupported: { base: string; head: string; diagnostics: CargoFeatureCycleDiagnostic[] }[];
};

function graph(name: string): Graph {
  const { roots, linked, openBlue } = corpus.snapshots[name]!;
  const edges = [...corpus.fixedEdges];
  if (linked) edges.push(corpus.bridge);
  if (!openBlue) edges.push(corpus.blueReturn);
  return { roots, edges };
}

// Only these fictional names use the package/feature shorthand.
function ref(name: string): CargoFeatureReference {
  const [packageId, feature] = name.split('/');
  return { packageId: packageId!, feature: feature! };
}

function snapshot({ roots, edges }: Graph): CargoFeatureCycleSnapshot {
  return {
    workspace: corpus.workspace,
    roots: roots.map(ref),
    featureEdges: edges.map(([from, to]) => ({ from: ref(from), to: ref(to) })),
  };
}

function reachable({ roots, edges }: Graph) {
  const seen = new Set<string>();
  const pending = [...roots];
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const [from, to] of edges) if (from === node) pending.push(to);
  }
  return seen;
}

function checkWitness(group: CargoFeatureCycleGroup, head: CargoFeatureCycleSnapshot) {
  const { witness, members } = group;
  if (!group.reachable) {
    expect(witness).toEqual([]);
    return;
  }
  expect(head.roots).toContainEqual(witness[0]);
  for (let i = 1; i < witness.length; i++) {
    expect(head.featureEdges).toContainEqual({ from: witness[i - 1], to: witness[i] });
  }
  // Both components are simple two-node loops, starting at the first sorted member.
  expect(witness.slice(-3)).toEqual([members[0], members[1], members[0]]);
}

// All fixture cycles are disjoint pairs. Look for reciprocal edges without
// using the comparator's component search or the hand-labeled member lists.
function cycles({ edges }: Graph) {
  return edges
    .filter(([a, b]) => a < b && edges.some(([from, to]) => from === b && to === a))
    .sort(([a], [b]) => a.localeCompare(b));
}

function checkReachability(base: Graph, head: Graph, groups: readonly CargoFeatureCycleGroup[]) {
  const before = reachable(base);
  const after = reachable(head);
  const oldPairs = cycles(base);
  const pairs = cycles(head);
  expect(pairs).toHaveLength(2);
  const members = pairs.flat().filter((member) => after.has(member));
  expect(groups.filter((group) => group.reachable).flatMap((group) => group.members)).toEqual(
    members.map(ref),
  );

  const statuses = pairs.map(([a, b]) => {
    if (!after.has(a)) return 'dormant';
    if (!oldPairs.some(([x, y]) => x === a && y === b)) return 'new_cycle';
    return before.has(a) ? 'pre_existing_reachable' : 'newly_reachable';
  });
  expect(groups.map((group) => group.status)).toEqual(statuses);
}

function replay(example: Example) {
  const base = graph(example.base);
  const head = graph(example.head);
  const input = { base: snapshot(base), head: snapshot(head) };
  const expected = example.groups.map(({ members, status, witness }) => ({
    members: members.map(ref),
    status,
    reachable: status !== 'dormant',
    witness: witness.map(ref),
  }));
  const result = analyzeCargoFeatureCycleReachability(input);
  expect(result).toMatchObject({
    adapterVersion: corpus.adapterVersion,
    evidenceCeiling: 'static_tool',
    complete: true,
    diagnostics: [],
  });
  return { base, head, input, expected, actual: result.groups };
}

function identities(id: string, groups: readonly CargoFeatureCycleGroup[]) {
  const pair = ({ packageId, feature }: CargoFeatureReference) => [packageId, feature];
  return groups
    .filter(({ status }) => status === 'new_cycle' || status === 'newly_reachable')
    .map(({ status, members, witness }) =>
      JSON.stringify([id, status, members.map(pair), witness.map(pair)]),
    );
}

function score(expected: string[], actual: string[]) {
  const remaining = [...expected];
  for (const identity of actual) {
    const index = remaining.indexOf(identity);
    if (index !== -1) remaining.splice(index, 1);
  }
  const misses = remaining.length;
  const tp = expected.length - misses;
  return {
    tp,
    fp: actual.length - tp,
    misses,
    precision: tp / actual.length,
    recall: tp / expected.length,
  };
}

describe('Cargo dormant cycle activation corpus v1', () => {
  it.each(corpus.cases)(
    'checks $id ($label) against both root traversals and head edges',
    (example) => {
      const { base, head, input, expected, actual } = replay(example);
      checkReachability(base, head, actual);
      for (const group of actual) checkWitness(group, input.head);
      expect(actual).toEqual(expected);
      expect(example.label).toBe(identities(example.id, expected).length ? 'positive' : 'clean');
    },
  );

  it('scores each activation once and detects a single substituted identity', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('cargo-dormant-cycle-activation-corpus-v1');
    expect(new Set(corpus.cases.map((c) => c.id)).size).toBe(8);
    expect(corpus.cases.filter((c) => c.label === 'clean')).toHaveLength(4);
    const expected: string[] = [];
    const actual: string[] = [];
    const wrong: string[] = [];
    for (const example of corpus.cases) {
      const groups = replay(example);
      expected.push(...identities(example.id, groups.expected));
      actual.push(...identities(example.id, groups.actual));
      // Replace the second activation with a duplicate of the first in the same case.
      const altered =
        example.id === 'both-changes'
          ? [groups.expected[0]!, groups.expected[0]!]
          : groups.expected;
      wrong.push(...identities(example.id, altered));
    }
    expect(score(expected, actual)).toEqual({ tp: 5, fp: 0, misses: 0, precision: 1, recall: 1 });
    expect(score(wrong, actual)).toEqual({
      tp: 4,
      fp: 1,
      misses: 1,
      precision: 4 / 5,
      recall: 4 / 5,
    });
    expect(score(expected, [...actual, actual[0]!])).toEqual({
      tp: 5,
      fp: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });
  });

  it('withholds conclusions for unresolved inputs outside the score', () => {
    expect(corpus.unsupported).toHaveLength(2);
    for (const { base, head, diagnostics } of corpus.unsupported) {
      const result = analyzeCargoFeatureCycleReachability({
        base: snapshot(graph(base)),
        head: snapshot(graph(head)),
      });
      expect(result.complete).toBe(false);
      expect(result.diagnostics).toEqual(diagnostics);
      expect(result.groups).toEqual([]);
    }
  });
});
