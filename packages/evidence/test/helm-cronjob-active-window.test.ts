import { describe, expect, it } from 'vitest';
import {
  HELM_CRONJOB_ACTIVE_WINDOW_LIMIT,
  compareHelmCronJobActiveWindow,
  type HelmCronJobDocument,
  type HelmCronJobFixedInterval,
  type HelmCronJobRender,
} from '../src/helm-cronjob-active-window.js';

const cronJob = (
  overrides: Partial<HelmCronJobDocument> & { readonly name?: string } = {},
): HelmCronJobDocument => ({
  documentIndex: 0,
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  name: 'nightly',
  namespace: 'prod',
  schedule: '*/15 * * * *',
  concurrencyPolicy: 'Forbid',
  activeDeadlineSeconds: 600,
  ...overrides,
});

const interval = (overrides: Partial<HelmCronJobFixedInterval> = {}): HelmCronJobFixedInterval => ({
  name: 'nightly',
  namespace: 'prod',
  schedule: '*/15 * * * *',
  intervalSeconds: 900,
  ...overrides,
});

const render = (
  documents: readonly HelmCronJobDocument[],
  fixedIntervals: readonly HelmCronJobFixedInterval[] = [],
  completeness: HelmCronJobRender['completeness'] = 'complete',
  path = 'templates/cronjob.yaml',
): HelmCronJobRender => ({
  completeness,
  templates: [{ path, documents }],
  fixedIntervals,
});

describe('Helm CronJob active window comparator', () => {
  it('reports a newly introduced overlap when activeDeadlineSeconds crosses the fixed interval', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render([cronJob({ activeDeadlineSeconds: 900 })], [interval()]),
      after: render([cronJob({ activeDeadlineSeconds: 901 })], [interval()]),
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'newly-introduced-overlap',
        reason: 'deadline-exceeds-interval',
        name: 'nightly',
        namespace: 'prod',
        before: {
          concurrencyPolicy: 'Forbid',
          activeDeadlineSeconds: 900,
          intervalSeconds: 900,
        },
        after: {
          concurrencyPolicy: 'Forbid',
          activeDeadlineSeconds: 901,
          intervalSeconds: 900,
        },
        location: { templatePath: 'templates/cronjob.yaml', documentIndex: 0 },
        message:
          'Allowed active window (901s) exceeds fixed schedule interval (900s) while concurrencyPolicy is Forbid; a subsequent scheduled run may be skipped.',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.assessments).toEqual([
      {
        name: 'nightly',
        namespace: 'prod',
        status: 'overlap',
        beforeStatus: 'within-interval',
        afterStatus: 'overlap',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a newly introduced overlap when a schedule interval shortens below the deadline', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render(
        [cronJob({ schedule: '*/15 * * * *', activeDeadlineSeconds: 600 })],
        [interval({ schedule: '*/15 * * * *', intervalSeconds: 900 })],
      ),
      after: render(
        [cronJob({ schedule: '*/5 * * * *', activeDeadlineSeconds: 600 })],
        [interval({ schedule: '*/5 * * * *', intervalSeconds: 300 })],
      ),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'newly-introduced-overlap',
      reason: 'deadline-exceeds-interval',
      before: { activeDeadlineSeconds: 600, intervalSeconds: 900 },
      after: { activeDeadlineSeconds: 600, intervalSeconds: 300 },
      evidenceLevel: 'static_tool',
    });
    expect(result.findings[0]!.message).toContain('may be skipped');
  });

  it('does not report overlap when activeDeadlineSeconds equals the fixed interval', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render([cronJob({ activeDeadlineSeconds: 600 })], [interval()]),
      after: render([cronJob({ activeDeadlineSeconds: 900 })], [interval()]),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.assessments[0]).toMatchObject({
      beforeStatus: 'within-interval',
      afterStatus: 'within-interval',
      status: 'within-interval',
    });
  });

  it('reports a newly introduced overlap when concurrencyPolicy changes to Forbid with an existing long deadline', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render(
        [cronJob({ concurrencyPolicy: 'Allow', activeDeadlineSeconds: 1200 })],
        [interval()],
      ),
      after: render(
        [cronJob({ concurrencyPolicy: 'Forbid', activeDeadlineSeconds: 1200 })],
        [interval()],
      ),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'newly-introduced-overlap',
      reason: 'policy-changed-to-forbid',
      before: { concurrencyPolicy: 'Allow', activeDeadlineSeconds: 1200, intervalSeconds: 900 },
      after: { concurrencyPolicy: 'Forbid', activeDeadlineSeconds: 1200, intervalSeconds: 900 },
    });
  });

  it('does not report when an overlapping deadline is repaired or policy changes away from Forbid', () => {
    const repaired = compareHelmCronJobActiveWindow({
      before: render([cronJob({ activeDeadlineSeconds: 1200 })], [interval()]),
      after: render([cronJob({ activeDeadlineSeconds: 900 })], [interval()]),
    });
    expect(repaired.findings).toEqual([]);
    expect(repaired.assessments[0]).toMatchObject({
      beforeStatus: 'overlap',
      afterStatus: 'within-interval',
      status: 'within-interval',
    });

    const policyRelaxed = compareHelmCronJobActiveWindow({
      before: render(
        [cronJob({ concurrencyPolicy: 'Forbid', activeDeadlineSeconds: 1200 })],
        [interval()],
      ),
      after: render(
        [cronJob({ concurrencyPolicy: 'Replace', activeDeadlineSeconds: 1200 })],
        [interval()],
      ),
    });
    expect(policyRelaxed.findings).toEqual([]);
    expect(policyRelaxed.assessments[0]).toMatchObject({
      beforeStatus: 'overlap',
      afterStatus: 'not-forbidden',
      status: 'not-forbidden',
    });
  });

  it('does not re-report a pre-existing overlap that remains unchanged', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render([cronJob({ activeDeadlineSeconds: 1200 })], [interval()]),
      after: render([cronJob({ activeDeadlineSeconds: 1500 })], [interval()]),
    });

    expect(result.findings).toEqual([]);
    expect(result.assessments[0]).toMatchObject({
      beforeStatus: 'overlap',
      afterStatus: 'overlap',
      status: 'overlap',
    });
  });

  it('reports a newly added CronJob with Forbid and activeDeadlineSeconds exceeding its fixed interval', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render([], []),
      after: render([cronJob({ activeDeadlineSeconds: 1200 })], [interval()]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'newly-introduced-overlap',
      reason: 'cronjob-added',
      before: null,
      after: { concurrencyPolicy: 'Forbid', activeDeadlineSeconds: 1200, intervalSeconds: 900 },
    });
  });

  it('tracks two namespaces containing the same job name independently', () => {
    const before = render(
      [
        cronJob({ documentIndex: 0, namespace: 'alpha', activeDeadlineSeconds: 600 }),
        cronJob({ documentIndex: 1, namespace: 'beta', activeDeadlineSeconds: 600 }),
      ],
      [interval({ namespace: 'alpha' }), interval({ namespace: 'beta' })],
    );
    const after = render(
      [
        cronJob({ documentIndex: 0, namespace: 'alpha', activeDeadlineSeconds: 1200 }),
        cronJob({ documentIndex: 1, namespace: 'beta', activeDeadlineSeconds: 600 }),
      ],
      [interval({ namespace: 'alpha' }), interval({ namespace: 'beta' })],
    );

    const result = compareHelmCronJobActiveWindow({ before, after });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ name: 'nightly', namespace: 'alpha' });
    expect(result.assessments).toEqual([
      {
        name: 'nightly',
        namespace: 'alpha',
        status: 'overlap',
        beforeStatus: 'within-interval',
        afterStatus: 'overlap',
        evidenceLevel: 'static_tool',
      },
      {
        name: 'nightly',
        namespace: 'beta',
        status: 'within-interval',
        beforeStatus: 'within-interval',
        afterStatus: 'within-interval',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats calendar schedules with no trusted interval and absent deadlines as unknown without parsing cron', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render(
        [
          cronJob({
            documentIndex: 0,
            name: 'monthly-report',
            schedule: '0 2 1 * *',
            activeDeadlineSeconds: 600,
          }),
          cronJob({
            documentIndex: 1,
            name: 'no-deadline',
            schedule: '*/5 * * * *',
            activeDeadlineSeconds: undefined,
          }),
        ],
        [interval({ name: 'no-deadline', schedule: '*/5 * * * *', intervalSeconds: 300 })],
      ),
      after: render(
        [
          cronJob({
            documentIndex: 0,
            name: 'monthly-report',
            schedule: '0 2 1 * *',
            activeDeadlineSeconds: 600,
          }),
          cronJob({
            documentIndex: 1,
            name: 'no-deadline',
            schedule: '*/5 * * * *',
            activeDeadlineSeconds: undefined,
          }),
        ],
        [interval({ name: 'no-deadline', schedule: '*/5 * * * *', intervalSeconds: 300 })],
      ),
    });

    expect(result.findings).toEqual([]);
    expect(result.assessments.map((a) => ({ name: a.name, status: a.status }))).toEqual([
      { name: 'monthly-report', status: 'unknown' },
      { name: 'no-deadline', status: 'unknown' },
    ]);
    expect(result.diagnostics.map((d) => ({ code: d.code, name: d.name, side: d.side }))).toEqual([
      { code: 'missing-active-deadline', name: 'no-deadline', side: 'after' },
      { code: 'missing-active-deadline', name: 'no-deadline', side: 'before' },
      { code: 'missing-fixed-interval', name: 'monthly-report', side: 'after' },
      { code: 'missing-fixed-interval', name: 'monthly-report', side: 'before' },
    ]);
  });

  it('does not claim a newly introduced overlap when the prior state is unknown', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render([cronJob({ activeDeadlineSeconds: undefined })], [interval()]),
      after: render([cronJob({ activeDeadlineSeconds: 1200 })], [interval()]),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics.some((d) => d.code === 'prior-state-unknown')).toBe(true);
    expect(result.assessments[0]).toMatchObject({
      beforeStatus: 'unknown',
      afterStatus: 'overlap',
      status: 'unknown',
    });
  });

  it('returns inconclusive when either render is incomplete or failed', () => {
    const incomplete = compareHelmCronJobActiveWindow({
      before: render([cronJob()], [interval()], 'incomplete'),
      after: render([cronJob({ activeDeadlineSeconds: 1200 })], [interval()], 'complete'),
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.assessments).toEqual([]);
    expect(incomplete.evidenceCeiling).toBe('static_tool');
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        side: 'before',
        message: 'Render completeness is incomplete; comparison is inconclusive.',
        evidenceLevel: 'static_tool',
      },
    ]);

    const failed = compareHelmCronJobActiveWindow({
      before: render([cronJob()], [interval()], 'complete'),
      after: render([cronJob({ activeDeadlineSeconds: 1200 })], [interval()], 'failed'),
    });
    expect(failed.status).toBe('inconclusive');
    expect(failed.diagnostics[0]).toMatchObject({ code: 'render-unavailable', side: 'after' });
  });

  it('isolates per-CronJob malformed fields and duplicate identities without hiding sibling findings', () => {
    const before = render(
      [
        cronJob({ documentIndex: 0, name: 'bad-policy', concurrencyPolicy: 'Maybe' }),
        cronJob({ documentIndex: 1, name: 'bad-deadline', activeDeadlineSeconds: 0 }),
        cronJob({ documentIndex: 2, name: 'bad-interval', activeDeadlineSeconds: 600 }),
        cronJob({ documentIndex: 3, name: 'mismatch', schedule: '*/5 * * * *' }),
        cronJob({ documentIndex: 4, name: 'dup' }),
        cronJob({ documentIndex: 5, name: 'dup' }),
        cronJob({ documentIndex: 6, name: 'good', activeDeadlineSeconds: 600 }),
      ],
      [
        interval({ name: 'bad-policy' }),
        interval({ name: 'bad-deadline' }),
        interval({ name: 'bad-interval', intervalSeconds: -10 }),
        interval({ name: 'mismatch', schedule: '*/15 * * * *', intervalSeconds: 900 }),
        interval({ name: 'dup' }),
        interval({ name: 'good' }),
      ],
    );
    const after = render(
      [
        cronJob({ documentIndex: 0, name: 'bad-policy', concurrencyPolicy: 'Maybe' }),
        cronJob({ documentIndex: 1, name: 'bad-deadline', activeDeadlineSeconds: 0 }),
        cronJob({ documentIndex: 2, name: 'bad-interval', activeDeadlineSeconds: 600 }),
        cronJob({ documentIndex: 3, name: 'mismatch', schedule: '*/5 * * * *' }),
        cronJob({ documentIndex: 4, name: 'dup' }),
        cronJob({ documentIndex: 5, name: 'dup' }),
        cronJob({ documentIndex: 6, name: 'good', activeDeadlineSeconds: 1200 }),
      ],
      [
        interval({ name: 'bad-policy' }),
        interval({ name: 'bad-deadline' }),
        interval({ name: 'bad-interval', intervalSeconds: -10 }),
        interval({ name: 'mismatch', schedule: '*/15 * * * *', intervalSeconds: 900 }),
        interval({ name: 'dup' }),
        interval({ name: 'good' }),
      ],
    );

    const result = compareHelmCronJobActiveWindow({ before, after });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ name: 'good' });
    const codes = new Set(result.diagnostics.map((d) => d.code));
    expect(codes).toEqual(
      new Set([
        'invalid-concurrency-policy',
        'invalid-active-deadline',
        'invalid-fixed-interval',
        'interval-schedule-mismatch',
        'duplicate-cronjob',
      ]),
    );
  });

  it('rejects a schedule-tagged fixed interval when the CronJob schedule is absent', () => {
    const result = compareHelmCronJobActiveWindow({
      before: render(
        [cronJob({ schedule: undefined, activeDeadlineSeconds: 600 })],
        [interval({ schedule: '*/15 * * * *', intervalSeconds: 900 })],
      ),
      after: render(
        [cronJob({ schedule: undefined, activeDeadlineSeconds: 1200 })],
        [interval({ schedule: '*/15 * * * *', intervalSeconds: 900 })],
      ),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'interval-schedule-mismatch',
      'interval-schedule-mismatch',
    ]);
  });

  it('produces identical deterministic output when templates, documents, and intervals are reordered', () => {
    const a = compareHelmCronJobActiveWindow({
      before: {
        completeness: 'complete',
        templates: [
          {
            path: 'templates/a.yaml',
            documents: [
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-1',
                activeDeadlineSeconds: 600,
              }),
              cronJob({
                documentIndex: 1,
                namespace: 'ns-b',
                name: 'job-2',
                activeDeadlineSeconds: 600,
              }),
            ],
          },
          {
            path: 'templates/b.yaml',
            documents: [
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-3',
                activeDeadlineSeconds: undefined,
              }),
            ],
          },
        ],
        fixedIntervals: [
          interval({ namespace: 'ns-a', name: 'job-1', intervalSeconds: 900 }),
          interval({ namespace: 'ns-b', name: 'job-2', intervalSeconds: 900 }),
        ],
      },
      after: {
        completeness: 'complete',
        templates: [
          {
            path: 'templates/a.yaml',
            documents: [
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-1',
                activeDeadlineSeconds: 1200,
              }),
              cronJob({
                documentIndex: 1,
                namespace: 'ns-b',
                name: 'job-2',
                activeDeadlineSeconds: 1200,
              }),
            ],
          },
          {
            path: 'templates/b.yaml',
            documents: [
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-3',
                activeDeadlineSeconds: undefined,
              }),
            ],
          },
        ],
        fixedIntervals: [
          interval({ namespace: 'ns-a', name: 'job-1', intervalSeconds: 900 }),
          interval({ namespace: 'ns-b', name: 'job-2', intervalSeconds: 900 }),
        ],
      },
    });

    const b = compareHelmCronJobActiveWindow({
      before: {
        completeness: 'complete',
        templates: [
          {
            path: 'templates/b.yaml',
            documents: [
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-3',
                activeDeadlineSeconds: undefined,
              }),
            ],
          },
          {
            path: 'templates/a.yaml',
            documents: [
              cronJob({
                documentIndex: 1,
                namespace: 'ns-b',
                name: 'job-2',
                activeDeadlineSeconds: 600,
              }),
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-1',
                activeDeadlineSeconds: 600,
              }),
            ],
          },
        ],
        fixedIntervals: [
          interval({ namespace: 'ns-b', name: 'job-2', intervalSeconds: 900 }),
          interval({ namespace: 'ns-a', name: 'job-1', intervalSeconds: 900 }),
        ],
      },
      after: {
        completeness: 'complete',
        templates: [
          {
            path: 'templates/b.yaml',
            documents: [
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-3',
                activeDeadlineSeconds: undefined,
              }),
            ],
          },
          {
            path: 'templates/a.yaml',
            documents: [
              cronJob({
                documentIndex: 1,
                namespace: 'ns-b',
                name: 'job-2',
                activeDeadlineSeconds: 1200,
              }),
              cronJob({
                documentIndex: 0,
                namespace: 'ns-a',
                name: 'job-1',
                activeDeadlineSeconds: 1200,
              }),
            ],
          },
        ],
        fixedIntervals: [
          interval({ namespace: 'ns-b', name: 'job-2', intervalSeconds: 900 }),
          interval({ namespace: 'ns-a', name: 'job-1', intervalSeconds: 900 }),
        ],
      },
    });

    expect(a).toEqual(b);
  });

  it('ignores non-CronJob documents and throws on malformed or oversized normalized input', () => {
    const withOtherResource = compareHelmCronJobActiveWindow({
      before: render(
        [
          { documentIndex: 0, apiVersion: 'v1', kind: 'ConfigMap', name: 'cfg', namespace: 'prod' },
          cronJob({ documentIndex: 1, activeDeadlineSeconds: 600 }),
        ],
        [interval()],
      ),
      after: render(
        [
          { documentIndex: 0, apiVersion: 'v1', kind: 'ConfigMap', name: 'cfg', namespace: 'prod' },
          cronJob({ documentIndex: 1, activeDeadlineSeconds: 600 }),
        ],
        [interval()],
      ),
    });
    expect(withOtherResource.assessments).toHaveLength(1);

    expect(() =>
      compareHelmCronJobActiveWindow({
        before: render([cronJob()], [], 'complete', '../escape.yaml'),
        after: render([], []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmCronJobActiveWindow({
        before: render([cronJob({ documentIndex: 0 }), cronJob({ documentIndex: 0 })], []),
        after: render([], []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmCronJobActiveWindow({
        before: render([cronJob()], [interval(), interval()]),
        after: render([], []),
      }),
    ).toThrow('invalid normalized input');

    const tooManyTemplates = Array.from(
      { length: HELM_CRONJOB_ACTIVE_WINDOW_LIMIT + 1 },
      (_, idx) => ({ path: `templates/t-${idx}.yaml`, documents: [] }),
    );
    expect(() =>
      compareHelmCronJobActiveWindow({
        before: { completeness: 'complete', templates: tooManyTemplates },
        after: render([], []),
      }),
    ).toThrow('invalid normalized input');
  });
});
