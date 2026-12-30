import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewQueueDeadLetterCoverage } from '../src/queue-dead-letter-coverage.js';

type Queue = { scope: string; name: string };
type Label = { code: string; queue: Queue };
type Case = {
  id: string;
  headSha: string;
  settings: unknown[];
  requirements: unknown[];
  inventory: { complete: boolean; queues: Queue[] };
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
  'dropped-required-route',
  'self-route',
  'scoped-multi-queue-cycle',
  'repaired-exact-delivery-limit',
  'unresolved-destination-complete-inventory',
  'unresolved-destination-partial-inventory',
] as const;
const corpusPath = new URL(
  '../../../fixtures/evaluation/dead-letter-route-corpus-v1/corpus.json',
  import.meta.url,
);

const key = (caseId: string, label: Label) =>
  JSON.stringify([caseId, label.code, label.queue.scope, label.queue.name]);

function score(
  expected: Array<{ caseId: string } & Label>,
  actual: Array<{ caseId: string } & Label>,
): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex(
      (label) => key(label.caseId, label) === key(diagnostic.caseId, diagnostic),
    );
    if (index === -1) falsePositives++;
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
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives),
    recall: truePositives + misses === 0 ? 1 : truePositives / (truePositives + misses),
  };
}

function evaluate(cases: Case[]) {
  if (cases.length === 0) throw new Error('Empty corpus');
  const ids = cases.map((entry) => entry.id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }
  const expected: Array<{ caseId: string } & Label> = [];
  const actual: Array<{ caseId: string } & Label> = [];
  for (const entry of cases) {
    expected.push(...entry.expected.map((label) => ({ caseId: entry.id, ...label })));
    actual.push(
      ...reviewQueueDeadLetterCoverage({
        headSha: entry.headSha,
        settings: entry.settings,
        requirements: entry.requirements,
        inventory: entry.inventory,
      }).observations.map(({ code, queue }) => ({ caseId: entry.id, code, queue })),
    );
  }
  return score(expected, actual);
}

const cases = JSON.parse(readFileSync(corpusPath, 'utf8')) as Case[];

describe('queue dead-letter route synthetic corpus v1', () => {
  it('matches independently authored labels by stable case, diagnostic and queue identity', () => {
    const result = evaluate(cases);
    console.info('Queue dead-letter route corpus score:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(cases.find((entry) => entry.id === 'repaired-exact-delivery-limit')?.expected).toEqual(
      [],
    );
    expect(
      cases.find((entry) => entry.id === 'unresolved-destination-partial-inventory')?.expected,
    ).toEqual([]);
  });

  it('counts a changed label as one miss and one extra and matches duplicate observations one to one', () => {
    const changed = structuredClone(cases);
    changed.find((entry) => entry.id === 'self-route')!.expected[0]!.code = 'dead-letter-cycle';
    expect(evaluate(changed)).toMatchObject({ falsePositives: 1, misses: 1 });
    expect(
      score(
        [{ caseId: 'one', code: 'route-to-self', queue: { scope: 'payments', name: 'shared' } }],
        [
          { caseId: 'one', code: 'route-to-self', queue: { scope: 'payments', name: 'shared' } },
          { caseId: 'one', code: 'route-to-self', queue: { scope: 'payments', name: 'shared' } },
        ],
      ),
    ).toMatchObject({ truePositives: 1, falsePositives: 1, misses: 0 });
    expect(() => evaluate([])).toThrow('Empty corpus');
    expect(() => evaluate(cases.filter((entry) => entry.id !== 'self-route'))).toThrow(
      'Missing or duplicate corpus case',
    );
  });
});
