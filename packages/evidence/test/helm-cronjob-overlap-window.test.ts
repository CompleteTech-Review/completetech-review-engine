import { describe, expect, it } from 'vitest';
import {
  compareHelmCronJobOverlapWindow,
  type HelmCronJobOverlapWindowDocument,
  type HelmCronJobOverlapWindowInterval,
  type HelmCronJobOverlapWindowRender,
} from '../src/helm-cronjob-overlap-window.js';

const job = (
  overrides: Partial<HelmCronJobOverlapWindowDocument> = {},
): HelmCronJobOverlapWindowDocument => ({
  documentIndex: 0,
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  name: 'nightly',
  namespace: 'prod',
  schedule: '*/15 * * * *',
  concurrencyPolicy: 'Allow',
  activeDeadlineSeconds: 600,
  ...overrides,
});
const interval = (
  overrides: Partial<HelmCronJobOverlapWindowInterval> = {},
): HelmCronJobOverlapWindowInterval => ({
  name: 'nightly',
  namespace: 'prod',
  schedule: '*/15 * * * *',
  intervalSeconds: 900,
  ...overrides,
});
const render = (
  documents: readonly HelmCronJobOverlapWindowDocument[],
  intervals: readonly HelmCronJobOverlapWindowInterval[] = [],
  path = 'templates/job.yaml',
  completeness: HelmCronJobOverlapWindowRender['completeness'] = 'complete',
): HelmCronJobOverlapWindowRender => ({
  completeness,
  templates: [{ path, documents }],
  fixedIntervals: intervals,
});

describe('Helm CronJob overlap window comparator', () => {
  it('quantifies an increased Allow window caused by a deadline edit and carries both sources', () => {
    const result = compareHelmCronJobOverlapWindow({
      before: render([job({ activeDeadlineSeconds: 900 })], [interval()], 'templates/before.yaml'),
      after: render([job({ activeDeadlineSeconds: 1800 })], [interval()], 'templates/after.yaml'),
    });
    expect(result.findings).toEqual([
      {
        code: 'allow-overlap-window-increased',
        name: 'nightly',
        namespace: 'prod',
        before: { deadlineSeconds: 900, intervalSeconds: 900, maximumScheduledStarts: 2 },
        after: { deadlineSeconds: 1800, intervalSeconds: 900, maximumScheduledStarts: 3 },
        deadlineDifferenceSeconds: 900,
        intervalDifferenceSeconds: 0,
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('quantifies an increased window caused by an interval edit and treats equality as a scheduled start', () => {
    const result = compareHelmCronJobOverlapWindow({
      before: render([job({ activeDeadlineSeconds: 900 })], [interval()]),
      after: render([job({ activeDeadlineSeconds: 900 })], [interval({ intervalSeconds: 300 })]),
    });
    expect(result.findings[0]).toMatchObject({
      before: { maximumScheduledStarts: 2 },
      after: { maximumScheduledStarts: 4 },
      deadlineDifferenceSeconds: 0,
      intervalDifferenceSeconds: -600,
    });
  });

  it('handles policy changes and leaves Forbid to its existing comparator', () => {
    const entersAllow = compareHelmCronJobOverlapWindow({
      before: render([job({ concurrencyPolicy: 'Forbid' })], [interval()]),
      after: render([job({ concurrencyPolicy: 'Allow' })], [interval()]),
    });
    expect(entersAllow.findings).toHaveLength(1);
    const leavesAllow = compareHelmCronJobOverlapWindow({
      before: render([job()], [interval()]),
      after: render([job({ concurrencyPolicy: 'Forbid' })], [interval()]),
    });
    expect(leavesAllow.findings).toEqual([]);
  });

  it('keeps omitted deadlines and variable schedules unknown and ignores unrelated jobs', () => {
    const result = compareHelmCronJobOverlapWindow({
      before: render(
        [
          job({ activeDeadlineSeconds: undefined }),
          job({
            name: 'monthly',
            documentIndex: 1,
            schedule: '0 0 1 * *',
            activeDeadlineSeconds: 900,
          }),
          { documentIndex: 2, apiVersion: 'v1', kind: 'ConfigMap', name: 'unrelated' },
        ],
        [interval()],
      ),
      after: render(
        [
          job({ activeDeadlineSeconds: undefined }),
          job({
            name: 'monthly',
            documentIndex: 1,
            schedule: '0 0 1 * *',
            activeDeadlineSeconds: 900,
          }),
          { documentIndex: 2, apiVersion: 'v1', kind: 'ConfigMap', name: 'unrelated' },
        ],
        [interval()],
      ),
    });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, d.name, d.side])).toEqual([
      ['missing-active-deadline', 'nightly', 'after'],
      ['missing-active-deadline', 'nightly', 'before'],
      ['missing-fixed-interval', 'monthly', 'after'],
      ['missing-fixed-interval', 'monthly', 'before'],
    ]);
  });

  it('does not report equality or unrelated unchanged Allow windows', () => {
    const result = compareHelmCronJobOverlapWindow({
      before: render([job({ activeDeadlineSeconds: 900 })], [interval()]),
      after: render([job({ activeDeadlineSeconds: 900 })], [interval()]),
    });
    expect(result.findings).toEqual([]);
  });
});
