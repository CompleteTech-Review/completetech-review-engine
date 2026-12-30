import { describe, expect, it } from 'vitest';
import { compareDbtLineageCycles } from '../src/dbt-lineage-cycles.js';

type Node = {
  unique_id: string;
  resource_type: 'model';
  depends_on?: { nodes: string[] };
};

type LabeledCase = {
  name: string;
  base: { nodes: Node[]; sources: [] };
  head: { nodes: Node[]; sources: [] };
  newlyCyclicModelIds: string[];
  dependentModelIds: string[];
};

const model = (unique_id: string, nodes?: string[]): Node => ({
  unique_id,
  resource_type: 'model',
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
});
const manifest = (...nodes: Node[]) => ({ nodes, sources: [] as [] });

// Labels are authored from the graph transitions below, independently of comparator output.
const corpus: LabeledCase[] = [
  {
    name: 'persistent cycle with a newly dependent model',
    base: manifest(model('model.p.a', ['model.p.b']), model('model.p.b', ['model.p.a'])),
    head: manifest(
      model('model.p.a', ['model.p.b']),
      model('model.p.b', ['model.p.a']),
      model('model.p.consumer', ['model.p.b']),
    ),
    newlyCyclicModelIds: [],
    dependentModelIds: ['model.p.consumer'],
  },
  {
    name: 'new loop reached from three outside models',
    base: manifest(
      model('model.n.a', ['model.n.b']),
      model('model.n.b', ['model.n.c']),
      model('model.n.c', []),
      model('model.n.x', ['model.n.a']),
      model('model.n.y', ['model.n.b']),
      model('model.n.z', ['model.n.x']),
    ),
    head: manifest(
      model('model.n.a', ['model.n.b']),
      model('model.n.b', ['model.n.c']),
      model('model.n.c', ['model.n.a']),
      model('model.n.x', ['model.n.a']),
      model('model.n.y', ['model.n.b']),
      model('model.n.z', ['model.n.x']),
    ),
    newlyCyclicModelIds: ['model.n.a', 'model.n.b', 'model.n.c'],
    dependentModelIds: ['model.n.x', 'model.n.y', 'model.n.z'],
  },
  {
    name: 'clean diamond',
    base: manifest(
      model('model.d.root', ['model.d.left', 'model.d.right']),
      model('model.d.left', ['model.d.leaf']),
      model('model.d.right', ['model.d.leaf']),
      model('model.d.leaf', []),
    ),
    head: manifest(
      model('model.d.root', ['model.d.left', 'model.d.right']),
      model('model.d.left', ['model.d.leaf']),
      model('model.d.right', ['model.d.leaf']),
      model('model.d.leaf', []),
    ),
    newlyCyclicModelIds: [],
    dependentModelIds: [],
  },
  {
    name: 'cycle repaired in head',
    base: manifest(
      model('model.r.a', ['model.r.b']),
      model('model.r.b', ['model.r.a']),
      model('model.r.consumer', ['model.r.a']),
    ),
    head: manifest(
      model('model.r.a', ['model.r.b']),
      model('model.r.b', []),
      model('model.r.consumer', ['model.r.a']),
    ),
    newlyCyclicModelIds: [],
    dependentModelIds: [],
  },
  {
    name: 'unresolved base dependency makes the head loop uncertain',
    base: manifest(model('model.u.a', ['model.u.missing']), model('model.u.b', [])),
    head: manifest(model('model.u.a', ['model.u.b']), model('model.u.b', ['model.u.a'])),
    newlyCyclicModelIds: [],
    dependentModelIds: [],
  },
];

type Counts = { truePositive: number; falsePositive: number; falseNegative: number };
type Scores = Counts & { precision: number; recall: number };

function score(expected: readonly string[], actual: readonly string[]): Scores {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const truePositive = [...actualSet].filter((id) => expectedSet.has(id)).length;
  const falsePositive = actualSet.size - truePositive;
  const falseNegative = expectedSet.size - truePositive;
  return {
    truePositive,
    falsePositive,
    falseNegative,
    precision:
      truePositive + falsePositive === 0 ? 1 : truePositive / (truePositive + falsePositive),
    recall: truePositive + falseNegative === 0 ? 1 : truePositive / (truePositive + falseNegative),
  };
}

function edgeExists(nodes: readonly Node[], from: string, to: string): boolean {
  return nodes.some((node) => node.unique_id === from && node.depends_on?.nodes.includes(to));
}

describe('dbt lineage cycle impact labeled corpus', () => {
  it('matches independent per-model membership and downstream labels and validates witnesses', () => {
    const membershipCounts: Counts = { truePositive: 0, falsePositive: 0, falseNegative: 0 };
    const impactCounts: Counts = { truePositive: 0, falsePositive: 0, falseNegative: 0 };

    for (const example of corpus) {
      const result = compareDbtLineageCycles({ base: example.base, head: example.head });
      expect(result.evidenceLevel, example.name).toBe('model_inferred');
      expect(result.newlyCyclicModelIds, example.name).toEqual(example.newlyCyclicModelIds);
      expect(result.dependentModelIds, example.name).toEqual(example.dependentModelIds);

      const membership = score(example.newlyCyclicModelIds, result.newlyCyclicModelIds);
      const impact = score(example.dependentModelIds, result.dependentModelIds);
      for (const key of ['truePositive', 'falsePositive', 'falseNegative'] as const) {
        membershipCounts[key] += membership[key];
        impactCounts[key] += impact[key];
      }

      for (const cycle of result.cycles) {
        expect(cycle.evidenceLevel, example.name).toBe('model_inferred');
        expect(cycle.witness.length, example.name).toBeGreaterThan(1);
        expect(cycle.witness[0], example.name).toBe(cycle.witness.at(-1));
        for (let index = 0; index < cycle.witness.length - 1; index++) {
          expect(
            edgeExists(example.head.nodes, cycle.witness[index]!, cycle.witness[index + 1]!),
            `${example.name}: witness edge ${cycle.witness[index]} -> ${cycle.witness[index + 1]}`,
          ).toBe(true);
        }
      }
    }

    expect(scoresFromCounts(membershipCounts)).toEqual({
      truePositive: 3,
      falsePositive: 0,
      falseNegative: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoresFromCounts(impactCounts)).toEqual({
      truePositive: 4,
      falsePositive: 0,
      falseNegative: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a membership/impact role swap although the positive totals are unchanged', () => {
    const example = corpus[1]!;
    const result = compareDbtLineageCycles({ base: example.base, head: example.head });
    expect(result.newlyCyclicModelIds).toHaveLength(example.dependentModelIds.length);
    expect(result.dependentModelIds).toHaveLength(example.newlyCyclicModelIds.length);
    // Both roles have three labeled models in this case; swapping them preserves counts.
    const expectedMembership = ['model.n.a', 'model.n.b', 'model.n.c'];
    const expectedImpact = ['model.n.x', 'model.n.y', 'model.n.z'];
    const swappedMembership = score(expectedMembership, result.dependentModelIds);
    const swappedImpact = score(expectedImpact, result.newlyCyclicModelIds);
    expect(swappedMembership.precision).toBe(0);
    expect(swappedMembership.recall).toBe(0);
    expect(swappedImpact.precision).toBe(0);
    expect(swappedImpact.recall).toBe(0);
  });
});

function scoresFromCounts(counts: Counts): Scores {
  return {
    ...counts,
    precision:
      counts.truePositive + counts.falsePositive === 0
        ? 1
        : counts.truePositive / (counts.truePositive + counts.falsePositive),
    recall:
      counts.truePositive + counts.falseNegative === 0
        ? 1
        : counts.truePositive / (counts.truePositive + counts.falseNegative),
  };
}
