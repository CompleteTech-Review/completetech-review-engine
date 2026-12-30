import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { infer as Infer } from 'zod';
import { RaceWatchFindingSchema, buildRaceWatchPrompt } from '../src/index.js';

type Step =
  | { op: 'read'; key: string }
  | { op: 'write'; key: string; delta: number }
  | { op: 'add'; key: string; delta: number }
  | { op: 'acquire' | 'release'; lock: string };
type Actor = { id: string; steps: Step[] };
type Case = {
  id: string;
  kind: 'defect' | 'corrected';
  change: string;
  actors: Actor[];
  expectedLabels: { findingType: string; location: string; reason: string }[];
};
type Finding = Infer<typeof RaceWatchFindingSchema>;
type Corpus = {
  version: string;
  semantics: { scheduleBound: string; initialState: Record<string, number> };
  cases: Case[];
  recordedResponses: { caseId: string; findings: unknown[] }[];
};

const corpusUrl = new URL(
  './fixtures/evaluation/race-watch-baseline-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(await readFile(corpusUrl, 'utf8')) as Corpus;

type State = {
  positions: number[];
  values: Record<string, number>;
  reads: Record<string, Record<string, number>>;
  held: Record<string, string>;
  deadlock: boolean;
};

function enumerate(caseData: Case, initial: Record<string, number>) {
  const outcomes: State[] = [];
  const visit = (state: State): void => {
    if (
      state.positions.every((position, index) => position === caseData.actors[index]!.steps.length)
    ) {
      outcomes.push(state);
      return;
    }

    let advanced = false;
    caseData.actors.forEach((actor, actorIndex) => {
      const step = actor.steps[state.positions[actorIndex]!];
      if (!step) return;
      if (step.op === 'acquire' && state.held[step.lock] !== undefined) return;
      advanced = true;
      const next: State = {
        positions: [...state.positions],
        values: { ...state.values },
        reads: Object.fromEntries(
          Object.entries(state.reads).map(([key, values]) => [key, { ...values }]),
        ),
        held: { ...state.held },
        deadlock: false,
      };
      next.positions[actorIndex] = (next.positions[actorIndex] ?? 0) + 1;
      if (step.op === 'read') {
        (next.reads[actor.id] ??= {})[step.key] = next.values[step.key]!;
      } else if (step.op === 'write') {
        next.values[step.key] = next.reads[actor.id]![step.key]! + step.delta;
      } else if (step.op === 'add') {
        next.values[step.key] = next.values[step.key]! + step.delta;
      } else if (step.op === 'acquire') {
        next.held[step.lock] = actor.id;
      } else if (next.held[step.lock] === actor.id) {
        delete next.held[step.lock];
      }
      visit(next);
    });

    if (!advanced) outcomes.push({ ...state, deadlock: true });
  };

  visit({
    positions: caseData.actors.map(() => 0),
    values: { ...initial },
    reads: {},
    held: {},
    deadlock: false,
  });
  return outcomes;
}

describe('RaceWatch baseline corpus v1', () => {
  it('enumerates bounded order-preserving schedules for seeded and corrected examples', () => {
    expect(corpus.version).toBe('race-watch-baseline-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'lost-update-seeded',
      'lost-update-corrected',
      'lock-order-inversion-seeded',
      'lock-order-inversion-corrected',
    ]);
    const results = new Map(
      corpus.cases.map((item) => [item.id, enumerate(item, corpus.semantics.initialState)]),
    );
    expect(results.get('lost-update-seeded')!.some(({ values }) => values.counter !== 2)).toBe(
      true,
    );
    expect(results.get('lost-update-corrected')!.every(({ values }) => values.counter === 2)).toBe(
      true,
    );
    expect(results.get('lock-order-inversion-seeded')!.some(({ deadlock }) => deadlock)).toBe(true);
    expect(results.get('lock-order-inversion-corrected')!.every(({ deadlock }) => !deadlock)).toBe(
      true,
    );
    expect(
      corpus.cases
        .filter(({ kind }) => kind === 'defect')
        .every(({ expectedLabels }) => expectedLabels.length > 0),
    ).toBe(true);
    expect(
      corpus.cases
        .filter(({ kind }) => kind === 'corrected')
        .every(({ expectedLabels }) => expectedLabels.length === 0),
    ).toBe(true);
  });

  it('runs independent recorded responses through the prompt and finding schema, measuring misses and extras', () => {
    const cases = new Map(corpus.cases.map((item) => [item.id, item]));
    const labels = corpus.cases.flatMap((item) =>
      item.expectedLabels.map((label) => `${item.id}:${label.findingType}`),
    );
    const observed: string[] = [];

    for (const response of corpus.recordedResponses) {
      const item = cases.get(response.caseId);
      expect(item, `unknown response case ${response.caseId}`).toBeDefined();
      const context = `ctr-shared-pr-context-v1\nCase: ${item!.id}\n${item!.change}\n${JSON.stringify(item!.actors)}`;
      expect(buildRaceWatchPrompt(context)[0].content).toBe(context);
      for (const rawFinding of response.findings) {
        const finding: Finding = RaceWatchFindingSchema.parse(rawFinding);
        observed.push(`${response.caseId}:${finding.findingType}`);
        for (const evidenceLevel of ['static_tool', 'test_reproduced', 'runtime_verified']) {
          expect(RaceWatchFindingSchema.safeParse({ ...finding, evidenceLevel }).success).toBe(
            false,
          );
        }
      }
    }

    const expectedSet = new Set(labels);
    const observedSet = new Set(observed);
    const truePositives = observed.filter((label) => expectedSet.has(label)).length;
    const falsePositives = observed.filter((label) => !expectedSet.has(label)).length;
    const falseNegatives = labels.filter((label) => !observedSet.has(label)).length;
    expect({ truePositives, falsePositives, falseNegatives }).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(truePositives / (truePositives + falsePositives)).toBe(0.5);
    expect(truePositives / (truePositives + falseNegatives)).toBe(0.5);
  });
});
