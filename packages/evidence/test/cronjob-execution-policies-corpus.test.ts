import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { assert, describe, expect, it } from 'vitest';
import {
  compareHelmCronJobConcurrency,
  type HelmCronJobConcurrencyResult,
  type HelmCronJobDocument,
  type HelmCronJobRenderRevision,
} from '../src/helm-cronjob-concurrency.js';
import { compareHelmCronJobSuspension } from '../src/helm-cronjob-suspension.js';

type Suspension = ReturnType<typeof compareHelmCronJobSuspension>;
type Job = HelmCronJobDocument & { spec?: { suspend?: boolean } };
type Render = Omit<HelmCronJobRenderRevision, 'templates'> & {
  templates: { path: string; documents: Job[] }[];
};
interface CorpusCase {
  id: string;
  category: 'seeded' | 'clean' | 'unscored';
  before: Render;
  after: Render;
  expected: {
    concurrency: HelmCronJobConcurrencyResult['changes'];
    suspension: Suspension['changes'];
    concurrencyDiagnostics?: HelmCronJobConcurrencyResult['diagnostics'];
    suspensionDiagnostics?: Suspension['diagnostics'];
    duplicates?: Suspension['duplicates'];
    unassessed?: Suspension['unassessed'];
  };
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/cronjob-execution-policies-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function inventory(render: Render) {
  const { chart, renderRevision } = render;
  return { ...render, validation: { chart, renderRevision, report: [] } };
}

function observations({ templates }: Render) {
  return templates.flatMap(({ path, documents }) =>
    documents.flatMap(({ documentIndex, spec }) => {
      // A missing observation is different from a confirmed, defaulted field.
      if (spec === undefined) return [];
      const source = { templatePath: path, documentIndex };
      return spec.suspend === undefined ? [source] : [{ ...source, suspend: spec.suspend }];
    }),
  );
}

function replay({ before, after }: CorpusCase) {
  return {
    concurrency: compareHelmCronJobConcurrency({ before, after }),
    suspension: compareHelmCronJobSuspension({
      before: inventory(before),
      after: inventory(after),
      beforeSpecs: observations(before),
      afterSpecs: observations(after),
    }),
  };
}

const runs = corpus.cases.map((item) => ({ ...item, actual: replay(item) }));

// Consume each full label at most once, within its render pair and policy.
function score(cases: typeof runs, policy: 'concurrency' | 'suspension') {
  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  for (const { actual, expected } of cases) {
    const remaining = [...expected[policy]];
    for (const change of actual[policy].changes) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, change));
      if (index === -1) extras++;
      else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    misses += remaining.length;
  }
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('InfraSentry CronJob execution policies corpus v1', () => {
  const seeded = runs.find(({ id }) => id === 'allow-and-suspend')!;

  it('keeps the seeded, clean and unscored render pairs distinct', () => {
    expect(corpus.version).toBe(1);
    expect(runs.map(({ id, category }) => [id, category]).sort()).toEqual([
      ['allow-and-suspend', 'seeded'],
      ['ambiguous-identity', 'unscored'],
      ['defaulted-policies', 'seeded'],
      ['failed-base', 'unscored'],
      ['incomplete-head', 'unscored'],
      ['resume-and-defaults', 'clean'],
      ['unknown-policy-and-missing-spec', 'unscored'],
    ]);
  });

  it.each(runs)('$id retains exact changes and uncertainty for each helper', (item) => {
    const {
      actual: { concurrency, suspension },
      expected,
      category,
    } = item;
    expect(item.before.renderRevision).not.toBe(item.after.renderRevision);
    expect(concurrency.evidenceCeiling).toBe('static_tool');
    expect(suspension.evidenceCeiling).toBe('static_tool');
    expect(concurrency.diagnostics).toStrictEqual(expected.concurrencyDiagnostics ?? []);
    expect(suspension.diagnostics).toStrictEqual(expected.suspensionDiagnostics ?? []);
    const complete =
      item.before.completeness === 'complete' && item.after.completeness === 'complete';
    expect(suspension.status).toBe(complete ? 'complete' : 'inconclusive');
    expect(suspension.duplicates).toStrictEqual(expected.duplicates ?? []);
    expect(suspension.unassessed).toStrictEqual(expected.unassessed ?? []);
    if (suspension.status === 'complete') {
      expect(suspension.validationDiagnostics).toStrictEqual({ before: [], after: [] });
    }
    expect(concurrency.changes).toStrictEqual(expected.concurrency);
    expect(suspension.changes).toStrictEqual(expected.suspension);
    if (category !== 'seeded') {
      expect(concurrency.changes).toEqual([]);
      expect(suspension.changes).toEqual([]);
    }
    const suspensionUncertain =
      suspension.status === 'inconclusive' ||
      suspension.duplicates.length > 0 ||
      suspension.unassessed.length > 0;
    expect(concurrency.diagnostics.length > 0).toBe(category === 'unscored');
    expect(suspensionUncertain).toBe(category === 'unscored');
  });

  it('binds suspension observations to coordinates even when both inventories are reordered', () => {
    const reverse = (render: Render) => ({
      ...render,
      templates: render.templates.toReversed().map(({ path, documents }) => ({
        path,
        documents: documents.toReversed(),
      })),
    });
    expect(
      replay({ ...seeded, before: reverse(seeded.before), after: reverse(seeded.after) }),
    ).toStrictEqual(seeded.actual);
  });

  it('measures conclusive changes independently by policy', () => {
    const scored = runs.filter(({ category }) => category !== 'unscored');
    const concurrency = score(scored, 'concurrency');
    const suspension = score(scored, 'suspension');
    console.info('Local CronJob scores', {
      concurrency,
      suspension,
      unscored: runs.length - scored.length,
    });
    expect(concurrency).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(suspension).toEqual({ truePositives: 2, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('charges one miss and one extra for a substituted document or template', () => {
    const { concurrency, suspension } = seeded.expected;
    const policy = concurrency[0]!;
    const pause = suspension[0]!;
    const wrongDocument = {
      ...seeded.expected,
      concurrency: [
        { ...policy, afterSource: { ...policy.afterSource, documentIndex: 0 } },
        ...concurrency.slice(1),
      ],
    };
    const wrongTemplate = {
      ...seeded.expected,
      suspension: [
        { ...pause, before: { ...pause.before, templatePath: 'templates/cleanup.yaml' } },
        ...suspension.slice(1),
      ],
    };
    const penalty = { truePositives: 1, extras: 1, misses: 1, precision: 0.5, recall: 0.5 };
    expect(score([{ ...seeded, expected: wrongDocument }], 'concurrency')).toEqual(penalty);
    expect(score([{ ...seeded, expected: wrongTemplate }], 'suspension')).toEqual(penalty);
  });

  it('consumes a matching label only once', () => {
    const { suspension } = seeded.actual;
    assert(suspension.status === 'complete');
    const changes = [...suspension.changes, suspension.changes[0]!];
    const actual = { ...seeded.actual, suspension: { ...suspension, changes } };
    expect(score([{ ...seeded, actual }], 'suspension')).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
