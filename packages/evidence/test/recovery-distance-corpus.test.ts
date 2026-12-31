import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyRecoveryStepGrowth,
  type JourneyRecoveryStepGrowthEdge as Edge,
  type JourneyRecoveryStepGrowthFlow as Flow,
} from '../src/journey-recovery-step-growth.js';

type Label = {
  flowId: string;
  errorStateId: string;
  goalId: string;
  targetStateId: string;
  before: number;
  after: number;
};
type Route = 'direct' | 'required' | 'optional';
type Revision = Record<'checkout' | 'renewal', Route>;
type Case = { id: string; previous: Revision; head: Revision; labels: Label[] };

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/recovery-distance-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: number;
  shared: Pick<Flow, 'startStateId' | 'states' | 'edges'>;
  routes: Record<Route, Edge[]>;
  cases: [Case, Case, Case];
};

const [defect, clean, repair] = corpus.cases;

function snapshot(revision: Revision) {
  const flows: Flow[] = Object.entries(revision).map(([id, route]) => ({
    ...corpus.shared,
    id,
    status: 'complete',
    edges: [...corpus.shared.edges, ...corpus.routes[route]],
  }));
  return { flows };
}

// Exhaust the small fixture graphs. Removing a cycle can never increase action cost.
function paths(flow: Flow, from: string, to: string, visited: string[] = []): Edge[][] {
  if (from === to) return [[]];
  if (visited.includes(from)) return [];
  return flow.edges
    .filter((edge) => edge.from === from)
    .flatMap((edge) => paths(flow, edge.to, to, [...visited, from]).map((rest) => [edge, ...rest]));
}

const actions = (path: readonly Edge[]) => path.filter((edge) => edge.kind === 'user').length;

function verifyDistances(item: Case, side: 'previous' | 'head') {
  const distance = side === 'previous' ? 'before' : 'after';
  const remaining = new Set(item.labels);
  for (const flow of snapshot(item[side]).flows) {
    for (const state of flow.states) {
      if (!state.error) continue;
      expect(paths(flow, flow.startStateId!, state.id)).not.toHaveLength(0);
      for (const goal of state.error.goals) {
        const label = item.labels.find(
          (row) =>
            row.flowId === flow.id && row.errorStateId === state.id && row.goalId === goal.id,
        );
        if (!label)
          throw new Error(`Missing label in ${item.id} for ${flow.id}/${state.id}/${goal.id}`);
        expect(goal.targetStateIds).toEqual([label.targetStateId]);
        const routes = paths(flow, state.id, label.targetStateId);
        expect(Math.min(...routes.map(actions)), `${item.id} ${side} ${flow.id} ${state.id}`).toBe(
          label[distance],
        );
        remaining.delete(label);
      }
    }
  }
  expect(remaining.size).toBe(0);
}

function replay(item: Case): Label[] {
  const previous = snapshot(item.previous);
  const head = snapshot(item.head);
  const result = compareJourneyRecoveryStepGrowth({ previous, head });
  expect(result.losses).toEqual([]);
  return result.findings.map((finding) => {
    const { flowId, errorStateId, goalId, witness } = finding;
    const flow = head.flows.find((candidate) => candidate.id === flowId)!;
    const state = flow.states.find((candidate) => candidate.id === errorStateId)!;
    const goal = state.error!.goals.find((candidate) => candidate.id === goalId)!;
    const targetStateId = witness.at(-1)!.to;
    expect(finding.evidenceLevel).toBe('model_inferred');
    expect(goal.kind).toBe(finding.goalKind);
    expect(goal.targetStateIds).toContain(targetStateId);
    // Whole-path membership checks continuity and every (from, to, kind) in this head flow.
    expect(paths(flow, errorStateId, targetStateId)).toContainEqual(witness);
    const before = finding.previousMinUserActions;
    const after = finding.headMinUserActions;
    expect(actions(witness)).toBe(after);
    expect(finding.deltaUserActions).toBe(after - before);
    return { flowId, errorStateId, goalId, targetStateId, before, after };
  });
}

function score(actual: Label[], expected: Label[]) {
  const remaining = [...expected];
  let hits = 0;
  for (const row of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.flowId === row.flowId &&
        label.errorStateId === row.errorStateId &&
        label.goalId === row.goalId &&
        label.targetStateId === row.targetStateId &&
        label.before === row.before &&
        label.after === row.after,
    );
    if (index < 0) continue;
    remaining.splice(index, 1);
    hits++;
  }
  return { hits, extras: actual.length - hits, misses: remaining.length };
}

describe('JourneyWise recovery distance corpus v1', () => {
  it('checks both distances for every reachable error and scores increases within each PR', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'required-confirmation',
      'shortcut-kept',
      'shortcut-restored',
    ]);
    let hits = 0;
    let extras = 0;
    let misses = 0;
    for (const item of corpus.cases) {
      verifyDistances(item, 'previous');
      verifyDistances(item, 'head');
      const expected = item.labels.filter((label) => label.after > label.before);
      const counts = score(replay(item), expected);
      expect(counts, item.id).toEqual({
        hits: item.id === 'required-confirmation' ? 2 : 0,
        extras: 0,
        misses: 0,
      });
      hits += counts.hits;
      extras += counts.extras;
      misses += counts.misses;
    }
    expect({ precision: hits / (hits + extras), recall: hits / (hits + misses) }).toEqual({
      precision: 1,
      recall: 1,
    });
  });

  it('requires confirmation on both tied checkout paths and restores the exact shortcut', () => {
    expect(corpus.shared.edges).toEqual(
      expect.arrayContaining([
        { from: 'checking', to: 'ready', kind: 'automatic' },
        { from: 'ready', to: 'checking', kind: 'automatic' },
      ]),
    );
    expect(defect.head).toEqual({ checkout: 'required', renewal: 'optional' });
    expect(repair.head.checkout).toBe('optional');
    expect(repair.previous).toEqual(defect.head);
    expect(repair.head).toEqual(clean.head);
    const { flows } = snapshot(defect.head);
    const checkout = flows.find((flow) => flow.id === 'checkout')!;
    const renewal = flows.find((flow) => flow.id === 'renewal')!;
    for (const label of defect.labels.filter((row) => row.flowId === checkout.id)) {
      const branches = paths(checkout, label.errorStateId, label.targetStateId);
      expect(branches.map(actions)).toEqual([label.after, label.after]);
      for (const branch of branches) {
        expect(branch).toContainEqual({ from: 'confirm', to: 'retry', kind: 'user' });
      }
      expect(paths(renewal, label.errorStateId, label.targetStateId).map(actions)).toContain(
        label.before,
      );
    }
    expect(corpus.routes.optional).toHaveLength(corpus.routes.required.length + 1);
    expect(corpus.routes.optional).toEqual(
      expect.arrayContaining([...corpus.routes.required, ...corpus.routes.direct]),
    );
  });

  it('keeps the same witnesses when the tied branches and flows are reversed', () => {
    function reversed(revision: Revision) {
      return {
        flows: snapshot(revision)
          .flows.reverse()
          .map((flow) => ({
            ...flow,
            states: [...flow.states].reverse(),
            edges: [...flow.edges].reverse(),
          })),
      };
    }
    const { previous, head } = defect;
    expect(
      compareJourneyRecoveryStepGrowth({ previous: reversed(previous), head: reversed(head) }),
    ).toEqual(
      compareJourneyRecoveryStepGrowth({ previous: snapshot(previous), head: snapshot(head) }),
    );
  });

  it('counts wrong identities or distances as an extra and a miss and consumes each label once', () => {
    const expected = defect.labels.filter((label) => label.after > label.before);
    const actual = replay(defect);
    for (const change of [
      { flowId: 'renewal' },
      { errorStateId: 'other' },
      { goalId: 'other' },
      { targetStateId: 'confirm' },
      { before: 99 },
      { after: 99 },
    ]) {
      const wrong = [{ ...expected[0]!, ...change }, ...expected.slice(1)];
      expect(score(actual, wrong)).toEqual({ hits: 1, extras: 1, misses: 1 });
    }
    expect(score([...actual, actual[0]!], expected)).toEqual({ hits: 2, extras: 1, misses: 0 });
  });
});
