import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareHelmCronJobActiveWindow,
  type HelmCronJobAssessment,
  type HelmCronJobDiagnostic,
  type HelmCronJobOverlapFinding,
  type HelmCronJobRender,
} from '../src/helm-cronjob-active-window.js';

type FindingLabel = Omit<HelmCronJobOverlapFinding, 'message'>;

interface CorpusCase {
  id: string;
  beforeRevision: string;
  afterRevision: string;
  labels: {
    findings: FindingLabel[];
    assessments: HelmCronJobAssessment[];
    diagnostics: Omit<HelmCronJobDiagnostic, 'message'>[];
  };
}

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/cronjob-window-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; revisions: Record<string, HelmCronJobRender>; cases: CorpusCase[] };

function withoutMessage<T extends { message: string }>({ message: _message, ...label }: T) {
  return label;
}

// Match within one PR and consume each label at most once, regardless of output order.
function score(actual: FindingLabel[], expected: FindingLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
  };
}

function reverse(render: HelmCronJobRender): HelmCronJobRender {
  return {
    ...render,
    templates: render.templates.toReversed().map(({ path, documents }) => ({
      path,
      documents: documents.toReversed(),
    })),
    fixedIntervals: (render.fixedIntervals ?? []).toReversed(),
  };
}

describe('InfraSentry Helm CronJob active window corpus v1', () => {
  it('retains the paired edits, controls and unknowns', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'clean-equality',
      'clean-moved-overlap',
      'repaired-schedule',
      'seeded-deadline-increase',
      'seeded-policy-change',
      'seeded-shorter-interval',
      'unknown-current-interval',
      'unknown-prior-deadline',
    ]);
    const shortened = corpus.cases.find(({ id }) => id === 'seeded-shorter-interval')!;
    const repaired = corpus.cases.find(({ id }) => id === 'repaired-schedule')!;
    expect(repaired.beforeRevision).toBe(shortened.afterRevision);
    expect(repaired.afterRevision).toBe(shortened.beforeRevision);
  });

  it('keeps equality exact and moves the two sweeps without changing their windows', () => {
    function sweep(revision: string, namespace: string) {
      const render = corpus.revisions[revision]!;
      const matches = (job: { namespace?: string; name: string }) =>
        job.namespace === namespace && job.name === 'sweep';
      const template = render.templates.find(({ documents }) => documents.some(matches))!;
      const job = template.documents.find(matches)!;
      return {
        path: template.path,
        index: job.documentIndex,
        deadline: job.activeDeadlineSeconds,
        interval: render.fixedIntervals!.find(matches)!.intervalSeconds,
      };
    }

    const batch = { path: 'templates/batch.yaml', index: 0 };
    const maintenance = { path: 'templates/maintenance.yaml', index: 1 };
    const short = { deadline: 240, interval: 300 };
    const long = { deadline: 1200, interval: 900 };
    const equality = corpus.cases.find(({ id }) => id === 'clean-equality')!;
    const moved = corpus.cases.find(({ id }) => id === 'clean-moved-overlap')!;
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-deadline-increase')!;
    expect(equality.beforeRevision).toBe(seeded.beforeRevision);
    expect(moved.beforeRevision).toBe(seeded.beforeRevision);
    expect(sweep(seeded.beforeRevision, 'orders')).toEqual({ ...batch, ...short });
    expect(sweep(seeded.beforeRevision, 'archive')).toEqual({ ...maintenance, ...long });
    expect(sweep(equality.afterRevision, 'orders')).toEqual({
      ...batch,
      deadline: 300,
      interval: 300,
    });
    expect(sweep(moved.afterRevision, 'orders')).toEqual({ ...maintenance, ...short });
    expect(sweep(moved.afterRevision, 'archive')).toEqual({ ...batch, ...long });
    expect(sweep(seeded.afterRevision, 'archive')).toEqual({ ...batch, ...long });
  });

  it('scores new conflicts one to one and keeps unknown workloads unscored', () => {
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let unscored = 0;
    for (const { id, beforeRevision, afterRevision, labels } of corpus.cases) {
      const before = corpus.revisions[beforeRevision]!;
      const after = corpus.revisions[afterRevision]!;
      const result = compareHelmCronJobActiveWindow({ before, after });
      expect(result.status, id).toBe('complete');
      expect(result.evidenceCeiling, id).toBe('static_tool');
      expect(result.assessments, id).toStrictEqual(labels.assessments);
      expect(result.diagnostics.map(withoutMessage), id).toStrictEqual(labels.diagnostics);
      expect(
        compareHelmCronJobActiveWindow({ before: reverse(before), after: reverse(after) }),
        id,
      ).toStrictEqual(result);

      const actual = result.findings.map(withoutMessage);
      for (const { namespace, name, status } of labels.assessments) {
        if (status !== 'unknown') continue;
        unscored++;
        const matches = (finding: FindingLabel) =>
          finding.namespace === namespace && finding.name === name;
        expect(actual.filter(matches), id).toEqual([]);
        expect(labels.findings.filter(matches), id).toEqual([]);
      }
      const counts = score(actual, labels.findings);
      expect(counts.falsePositives, id).toBe(0);
      expect(counts.falseNegatives, id).toBe(0);
      truePositives += counts.truePositives;
      falsePositives += counts.falsePositives;
      falseNegatives += counts.falseNegatives;
    }
    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    expect({ truePositives, falsePositives, falseNegatives, precision, recall, unscored }).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscored: 3,
    });
  });

  it('counts misattributed evidence as both an extra and a miss, and duplicates as extras', () => {
    const item = corpus.cases.find(({ id }) => id === 'seeded-deadline-increase')!;
    const actual = compareHelmCronJobActiveWindow({
      before: corpus.revisions[item.beforeRevision]!,
      after: corpus.revisions[item.afterRevision]!,
    }).findings.map(withoutMessage);
    const label = item.labels.findings[0]!;
    for (const changed of [
      { ...label, namespace: 'archive' },
      { ...label, name: 'rotate' },
      { ...label, location: { ...label.location, documentIndex: 0 } },
      { ...label, location: { ...label.location, templatePath: 'templates/batch.yaml' } },
      { ...label, before: { ...label.before, activeDeadlineSeconds: 241 } },
      { ...label, after: { ...label.after, intervalSeconds: 301 } },
    ]) {
      expect(score(actual, [changed])).toEqual({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
      });
    }
    expect(score([...actual, ...actual], [label])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
    });
  });
});
