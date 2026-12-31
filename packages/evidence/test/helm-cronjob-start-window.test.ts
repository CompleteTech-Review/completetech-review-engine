import { describe, expect, it } from 'vitest';
import { compareHelmCronJobStartWindows } from '../src/helm-cronjob-start-window.js';

const chart = { name: 'shop', version: '1.0.0' };
const job = (options: {
  name?: string;
  namespace?: string;
  seconds?: number;
  suspended?: boolean;
  documentIndex?: number;
}) => ({
  documentIndex: options.documentIndex ?? 0,
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  name: options.name ?? 'cleanup',
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  ...(options.seconds === undefined ? {} : { startingDeadlineSeconds: options.seconds }),
  ...(options.suspended === undefined ? {} : { suspended: options.suspended }),
});
const render = (
  documents: ReturnType<typeof job>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  version = chart.version,
) => ({
  chart: { ...chart, version },
  completeness,
  templates: [{ path: 'templates/cronjobs.yaml', documents }],
});
const compare = (
  before: ReturnType<typeof render>,
  after: ReturnType<typeof render>,
  requirements = [{ name: 'cleanup', namespace: 'demo', minimumSeconds: 300 }],
) => compareHelmCronJobStartWindows({ before, after, requirements });

describe('Helm CronJob start windows', () => {
  it('reports a newly shortened deadline below the explicit budget with both source coordinates', () => {
    const result = compare(
      render([job({ namespace: 'demo', seconds: 600 })]),
      render([job({ namespace: 'demo', seconds: 120 })]),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'start-window-below-requirement',
        minimumSeconds: 300,
        configuredSeconds: 120,
        beforeSource: { templatePath: 'templates/cronjobs.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/cronjobs.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      }),
    ]);
    expect(result.schemaVersion).toBe('helm-cronjob-start-window/v1');
  });

  it('accepts equality and reductions that remain sufficient', () => {
    for (const seconds of [300, 450]) {
      expect(
        compare(
          render([job({ namespace: 'demo', seconds: 600 })]),
          render([job({ namespace: 'demo', seconds })]),
        ).findings,
      ).toEqual([]);
    }
  });

  it('does not conflate an absent deadline with zero', () => {
    const absent = compare(
      render([job({ namespace: 'demo', seconds: 600 })]),
      render([job({ namespace: 'demo' })]),
    );
    const zero = compare(
      render([job({ namespace: 'demo' })]),
      render([job({ namespace: 'demo', seconds: 0 })]),
    );
    expect(absent.findings).toEqual([]);
    expect(zero.findings[0]?.configuredSeconds).toBe(0);
  });

  it('skips a suspended CronJob', () => {
    expect(
      compare(
        render([job({ namespace: 'demo', seconds: 600 })]),
        render([job({ namespace: 'demo', seconds: 0, suspended: true })]),
      ).findings,
    ).toEqual([]);
  });

  it('matches same names independently by namespace', () => {
    const result = compare(
      render([
        job({ namespace: 'blue', seconds: 600 }),
        job({ namespace: 'green', seconds: 600, documentIndex: 1 }),
      ]),
      render([
        job({ namespace: 'blue', seconds: 0 }),
        job({ namespace: 'green', seconds: 600, documentIndex: 1 }),
      ]),
      [
        { name: 'cleanup', namespace: 'blue', minimumSeconds: 300 },
        { name: 'cleanup', namespace: 'green', minimumSeconds: 300 },
      ],
    );
    expect(result.findings.map((finding) => finding.namespace)).toEqual(['blue']);
  });

  it('marks conflicting requirements and incomparable chart identities without conclusions', () => {
    const before = render([job({ namespace: 'demo', seconds: 600 })]);
    const after = render([job({ namespace: 'demo', seconds: 0 })]);
    const conflict = compare(before, after, [
      { name: 'cleanup', namespace: 'demo', minimumSeconds: 300 },
      { name: 'cleanup', namespace: 'demo', minimumSeconds: 600 },
    ]);
    expect(conflict.findings).toEqual([]);
    expect(conflict.status).toBe('inconclusive');
    expect(conflict.diagnostics.map((item) => item.code)).toContain('conflicting-requirements');
    const mismatched = compare(
      before,
      render([job({ namespace: 'demo', seconds: 0 })], 'complete', '2.0.0'),
    );
    expect(mismatched.findings).toEqual([]);
    expect(mismatched.diagnostics.map((item) => item.code)).toContain(
      'incomparable-chart-identity',
    );
  });

  it('retains independent findings when another job has conflicting requirements', () => {
    const result = compare(
      render([job({ namespace: 'blue', seconds: 600 }), job({ namespace: 'green', seconds: 600 })]),
      render([job({ namespace: 'blue', seconds: 120 }), job({ namespace: 'green', seconds: 120 })]),
      [
        { name: 'cleanup', namespace: 'blue', minimumSeconds: 300 },
        { name: 'cleanup', namespace: 'blue', minimumSeconds: 600 },
        { name: 'cleanup', namespace: 'green', minimumSeconds: 300 },
      ],
    );
    expect(result.status).toBe('inconclusive');
    expect(result.findings.map((finding) => finding.namespace)).toEqual(['green']);
    expect(result.diagnostics).toEqual([
      {
        code: 'conflicting-requirements',
        name: 'cleanup',
        namespace: 'blue',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not compare incomplete render inventories', () => {
    const result = compare(
      render([job({ namespace: 'demo', seconds: 600 })]),
      render([job({ namespace: 'demo', seconds: 0 })], 'incomplete'),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toContain('render-unavailable');
  });
});
