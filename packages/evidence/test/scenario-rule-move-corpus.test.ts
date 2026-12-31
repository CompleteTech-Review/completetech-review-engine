import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  traceGherkinRuleTransfers,
  type GherkinRuleTransferRecord,
} from '../src/gherkin-rule-transfer.js';

type CorpusCase = {
  id: string;
  input: Parameters<typeof traceGherkinRuleTransfers>[0];
  expected: ReturnType<typeof traceGherkinRuleTransfers>;
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/scenario-rule-move-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function witness(caseId: string, row: GherkinRuleTransferRecord) {
  if (row.beforeMembership.scope !== 'rule' || row.afterMembership.scope !== 'rule') {
    throw new Error(`Expected a rule pair in ${caseId}`);
  }
  return {
    caseId,
    scenarioId: row.scenarioId,
    from: row.beforeMembership.ruleId,
    to: row.afterMembership.ruleId,
  };
}

function labels(caseId: string, rows: readonly GherkinRuleTransferRecord[]) {
  return {
    transfers: rows.map((row) => witness(caseId, row)),
    changes: rows
      .filter((row) => row.backgroundChanged === true)
      .map((row) => ({
        ...witness(caseId, row),
        lost: row.lostStepIds,
        gained: row.gainedStepIds,
        retained: row.retainedStepIds,
        orderChanged: row.orderChanged,
      })),
  };
}

function score<T>(expected: readonly T[], actual: readonly T[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, item));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function evaluate() {
  return corpus.cases.map(({ id, input, expected }) => {
    const actual = traceGherkinRuleTransfers(input);
    expect(actual, id).toStrictEqual(expected);
    return { expected: labels(id, expected.transfers), actual: labels(id, actual.transfers) };
  });
}

describe('SpecTrace scenario rule moves v1', () => {
  it('keeps both same-titled scenarios in every synthetic PR', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'equivalent-backgrounds',
      'lost-and-gained',
      'paired-moves',
      'same-rule-edits',
    ]);
    for (const { id, input } of corpus.cases) {
      for (const snapshot of [input.before, input.after]) {
        const scenarios = snapshot.features.flatMap((feature) => feature.scenarios);
        expect(scenarios.map((scenario) => scenario.id).sort(), id).toEqual(['digital', 'paper']);
        expect(
          scenarios.map((scenario) => scenario.name),
          id,
        ).toEqual(['Send receipt', 'Send receipt']);
      }
    }
  });

  it('matches full outputs and scores transfers and changed backgrounds separately', () => {
    const runs = evaluate();
    const transfers = score(
      runs.flatMap(({ expected }) => expected.transfers),
      runs.flatMap(({ actual }) => actual.transfers),
    );
    const changes = score(
      runs.flatMap(({ expected }) => expected.changes),
      runs.flatMap(({ actual }) => actual.changes),
    );
    console.info('Scenario rule moves v1', { transfers, changes });
    expect(transfers).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(changes).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a swap of the two same-titled scenarios even with both rule pairs intact', () => {
    const { id, input, expected } = corpus.cases.find((item) => item.id === 'paired-moves')!;
    const swapped = expected.transfers.map((row) => ({
      ...row,
      scenarioId: row.scenarioId === 'digital' ? 'paper' : 'digital',
    }));
    const actual = labels(id, traceGherkinRuleTransfers(input).transfers);
    expect(score(labels(id, swapped).transfers, actual.transfers)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });
  });

  it.each([
    { scenarioId: 'paper' },
    { from: 'kiosk' },
    { to: 'kiosk' },
    { caseId: 'lost-and-gained' },
  ])('counts one miss and one extra for a misattributed background change %o', (patch) => {
    const runs = evaluate();
    const expected = runs.flatMap((run) => run.expected.changes);
    const actual = runs.flatMap((run) => run.actual.changes);
    const changed = expected.map((item) =>
      item.caseId === 'paired-moves' ? { ...item, ...patch } : item,
    );
    expect(score(changed, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('consumes each transfer label at most once even when the same move recurs across PRs', () => {
    const runs = evaluate();
    const expected = runs.flatMap((run) => run.expected.transfers);
    const actual = runs.flatMap((run) => run.actual.transfers);
    expect(score(expected, [...actual, actual[0]!])).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 0,
      precision: 0.8,
      recall: 1,
    });
  });
});
