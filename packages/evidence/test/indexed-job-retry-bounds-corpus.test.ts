import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { reviewHelmJobIndexBudget } from '../src/helm-job-index-budget.js';

type Input = Parameters<typeof reviewHelmJobIndexBudget>[0];
type Finding = ReturnType<typeof reviewHelmJobIndexBudget>['findings'][number];
type Profile = 'enabled' | 'disabled';
type Observation = Finding & { profile: Profile; renderRevision: string };
type Render = {
  renderRevision: string;
  completions?: number;
} & (
  | { status: 'complete'; labels: Record<string, Record<Profile, string[]>> }
  | { status: 'incomplete'; reason: string }
);

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/indexed-job-retry-bounds-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: number;
  chart: Input['chart'];
  profiles: Record<Profile, Input['capabilities']>;
  jobs: Input['jobs'];
  jobLabels: {
    name: string;
    documentIndex: number;
    bounds: { backoffLimitPerIndex?: number; maxFailedIndexes?: number };
  }[];
  diagnostics: Record<string, Pick<Finding, 'code' | 'field'>>;
  renders: Render[];
};

function score(expected: Observation[], actual: Observation[]) {
  const misses = [...expected];
  const extras: Observation[] = [];
  for (const finding of actual) {
    const index = misses.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index < 0) extras.push(finding);
    else misses.splice(index, 1);
  }
  const matches = expected.length - misses.length;
  return {
    matches,
    extras,
    misses,
    precision: actual.length ? matches / actual.length : null,
    recall: expected.length ? matches / expected.length : null,
  };
}

const profiles = ['enabled', 'disabled'] as const;
const projected = corpus.jobLabels.map(({ name, documentIndex, bounds }) => ({
  apiVersion: 'batch/v1',
  kind: 'Job',
  namespace: 'reports',
  name,
  source: { templatePath: 'templates/reports.yaml', documentIndex },
  bounds,
  evidenceLevel: 'static_tool' as const,
}));

function replay() {
  const expected: Observation[] = [];
  const actual: Observation[] = [];
  const unscored: string[] = [];
  const clean = { enabled: 0, disabled: 0 };

  for (const render of corpus.renders) {
    const { renderRevision, completions } = render;
    const jobs = corpus.jobs.map((job) => ({
      ...job,
      spec: { ...job.spec, ...(completions === undefined ? {} : { completions }) },
    }));
    const manifest = { chart: corpus.chart, renderRevision, jobs };

    for (const profile of profiles) {
      const result = reviewHelmJobIndexBudget({
        ...structuredClone(manifest),
        capabilities: corpus.profiles[profile],
      });
      const { findings, ...evidence } = result;
      expect(evidence, renderRevision).toStrictEqual({
        chart: { name: 'reports', version: '1.2.0' },
        renderRevision,
        jobs: projected,
        evidenceCeiling: 'static_tool',
      });

      if (render.status === 'incomplete') {
        expect(render.reason).toBeTruthy();
        expect(findings.length).toBeGreaterThan(0);
        unscored.push(`${renderRevision}/${profile}`);
        continue;
      }

      expect(Object.keys(render.labels).sort()).toEqual(jobs.map((job) => job.name).sort());
      for (const { bounds: _bounds, ...identity } of projected) {
        const labels = render.labels[identity.name]![profile];
        if (!labels.length) clean[profile]++;
        for (const label of labels) {
          const diagnostic = corpus.diagnostics[label];
          if (!diagnostic) throw new Error(`Unknown diagnostic: ${label}`);
          expected.push({ profile, renderRevision, ...identity, ...diagnostic });
        }
      }
      actual.push(...findings.map((finding) => ({ profile, renderRevision, ...finding })));
    }
  }
  return { expected, actual, clean, unscored };
}

describe('indexed Job retry bounds corpus v1', () => {
  it('crosses every retry and failed-index setting with the same counts and two profiles', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.profiles).toStrictEqual({
      enabled: { backoffLimitPerIndex: true, maxFailedIndexes: true },
      disabled: { backoffLimitPerIndex: false, maxFailedIndexes: false },
    });
    expect(corpus.renders.map((r) => [r.renderRevision, r.completions, r.status])).toEqual([
      ['omitted', undefined, 'complete'],
      ['zero', 0, 'complete'],
      ['three', 3, 'complete'],
      ['four', 4, 'complete'],
      ['partial', undefined, 'incomplete'],
    ]);
    expect(
      corpus.jobs.map(({ spec }) => [spec.backoffLimitPerIndex, spec.maxFailedIndexes]),
    ).toStrictEqual(
      [undefined, 0, 2].flatMap((retry) => [undefined, 0, 3, 4].map((limit) => [retry, limit])),
    );
    expect(new Set(corpus.jobs.map((job) => job.source.documentIndex)).size).toBe(12);
    for (const { spec } of corpus.jobs) {
      expect(spec.completionMode).toBe('Indexed');
      expect(spec.template?.spec?.restartPolicy).toBe('Never');
      expect(spec).not.toHaveProperty('completions');
    }
  });

  it('matches exact evidence one to one across conclusive renders, including clean controls', () => {
    const { expected, actual, clean, unscored } = replay();
    expect(unscored).toEqual(['partial/enabled', 'partial/disabled']);
    expect(clean).toEqual({ enabled: 22, disabled: 4 });
    const metrics = score(expected, actual);
    expect(metrics).toEqual({ matches: 144, extras: [], misses: [], precision: 1, recall: 1 });
    const unsupported = actual.filter(
      (finding) => finding.code === 'unsupported-capability-profile',
    );
    expect(unsupported).toHaveLength(68);
    expect(unsupported.every((finding) => finding.profile === 'disabled')).toBe(true);
    expect(actual.filter((finding) => finding.profile === 'enabled')).toHaveLength(38);
    console.info('Indexed Job retry bounds', { ...metrics, clean, unscored });
  });

  it('counts a wrong unsupported field as one miss and one extra even with both fields present', () => {
    const { expected, actual } = replay();
    const original = expected.find(
      (label) =>
        label.profile === 'disabled' &&
        label.renderRevision === 'four' &&
        label.name === 'retry-zero-limit-four' &&
        label.field === 'backoffLimitPerIndex',
    )!;
    expect(original.code).toBe('unsupported-capability-profile');
    const wrong = { ...original, field: 'maxFailedIndexes' as const };
    expect(expected).toContainEqual(wrong);
    const perturbed = expected.map((label) => (label === original ? wrong : label));
    expect(score(perturbed, actual)).toEqual({
      matches: 143,
      extras: [original],
      misses: [wrong],
      precision: 143 / 144,
      recall: 143 / 144,
    });
  });
});
