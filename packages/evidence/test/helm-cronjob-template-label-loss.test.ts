import { describe, expect, it } from 'vitest';
import {
  compareHelmCronJobTemplateLabelLoss,
  type HelmCronJobTemplateLabelDocument,
  type HelmCronJobTemplateLabelRevision,
} from '../src/helm-cronjob-template-label-loss.js';

const chart = { name: 'jobs', version: '1.0.0' };
const cron = (
  documentIndex: number,
  name: string,
  options: {
    namespace?: string;
    job?: Record<string, unknown>;
    cron?: Record<string, unknown>;
    pod?: Record<string, unknown>;
    apiVersion?: string;
    kind?: string;
  } = {},
): HelmCronJobTemplateLabelDocument => ({
  documentIndex,
  apiVersion: options.apiVersion ?? 'batch/v1',
  kind: options.kind ?? 'CronJob',
  name,
  ...(options.namespace ? { namespace: options.namespace } : {}),
  ...(options.job ? { jobTemplateMetadataLabels: options.job } : {}),
  ...(options.cron ? { metadataLabels: options.cron } : {}),
  ...(options.pod ? { podTemplateLabels: options.pod } : {}),
});
const rev = (
  id: string,
  documents: HelmCronJobTemplateLabelDocument[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  path = 'templates/cron.yaml',
): HelmCronJobTemplateLabelRevision => ({
  chart,
  renderRevision: id,
  completeness,
  templates: [{ path, documents }],
});
const selector = (name: string, matchLabels: Record<string, string>, namespace?: string) => ({
  name,
  matchLabels,
  ...(namespace ? { namespace } : {}),
});

describe('Helm CronJob generated Job label loss', () => {
  it('reports lost required keys carried at CronJob or Pod template level, without values', () => {
    const result = compareHelmCronJobTemplateLabelLoss({
      before: rev('r1', [
        cron(0, 'nightly', { namespace: 'ops', job: { app: 'reports', team: 'data' } }),
      ]),
      after: rev(
        'r2',
        [
          cron(4, 'nightly', {
            namespace: 'ops',
            job: { team: 'data' },
            cron: { app: 'reports' },
            pod: { team: 'data' },
          }),
        ],
        'complete',
        'templates/after.yaml',
      ),
      requiredSelectors: [selector('nightly', { team: 'data', app: 'reports' }, 'ops')],
    });
    expect(result.changes).toEqual([
      {
        code: 'required-job-label-missing',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'nightly',
        namespace: 'ops',
        lostKeys: ['app'],
        beforeSource: { templatePath: 'templates/cron.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('reports');
  });

  it('handles multiple lost keys and stable results for reordered selector and label maps', () => {
    const a = compareHelmCronJobTemplateLabelLoss({
      before: rev('r1', [cron(0, 'batch', { job: { z: 'last', a: 'first', steady: 'yes' } })]),
      after: rev('r2', [
        cron(0, 'batch', { job: { steady: 'yes' }, pod: { a: 'first', z: 'last' } }),
      ]),
      requiredSelectors: [selector('batch', { z: 'last', steady: 'yes', a: 'first' })],
    });
    const b = compareHelmCronJobTemplateLabelLoss({
      before: rev('r1', [cron(0, 'batch', { job: { steady: 'yes', a: 'first', z: 'last' } })]),
      after: rev('r2', [
        cron(0, 'batch', { pod: { z: 'last', a: 'first' }, job: { steady: 'yes' } }),
      ]),
      requiredSelectors: [selector('batch', { a: 'first', steady: 'yes', z: 'last' })],
    });
    expect(a.changes[0]?.lostKeys).toEqual(['a', 'z']);
    expect(b).toEqual(a);
  });

  it('ignores selectors not satisfied before, unchanged labels, and non-CronJobs', () => {
    const result = compareHelmCronJobTemplateLabelLoss({
      before: rev('r1', [
        cron(0, 'bad', { job: { app: 'wrong' } }),
        cron(1, 'steady', { job: { app: 'x' } }),
        cron(2, 'other', { apiVersion: 'apps/v1', kind: 'Deployment', job: { app: 'x' } }),
      ]),
      after: rev('r2', [
        cron(0, 'bad', { pod: { app: 'right' } }),
        cron(1, 'steady', { job: { app: 'x' } }),
        cron(2, 'other', { apiVersion: 'apps/v1', kind: 'Deployment' }),
      ]),
      requiredSelectors: [
        selector('bad', { app: 'right' }),
        selector('steady', { app: 'x' }),
        selector('other', { app: 'x' }),
      ],
    });
    expect(result.changes).toEqual([]);
  });

  it('keeps duplicate identities ambiguous and skips them', () => {
    const result = compareHelmCronJobTemplateLabelLoss({
      before: rev('r1', [cron(0, 'dup', { job: { app: 'x' } })]),
      after: {
        ...rev('r2', []),
        templates: [
          { path: 'templates/b.yaml', documents: [cron(3, 'dup', { job: {}, pod: { app: 'x' } })] },
          { path: 'templates/a.yaml', documents: [cron(1, 'dup', { cron: { app: 'x' } })] },
        ],
      },
      requiredSelectors: [selector('dup', { app: 'x' })],
    });
    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-cronjob-identity',
        revision: 'after',
        name: 'dup',
        locations: [
          { templatePath: 'templates/a.yaml', documentIndex: 1 },
          { templatePath: 'templates/b.yaml', documentIndex: 3 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns partial render diagnostics and distinguishes same names in namespaces', () => {
    const partial = compareHelmCronJobTemplateLabelLoss({
      before: rev('r1', [cron(0, 'sync', { job: { app: 'x' } })]),
      after: rev('r2', [cron(0, 'sync', { pod: { app: 'x' } })], 'incomplete'),
      requiredSelectors: [selector('sync', { app: 'x' })],
    });
    expect(partial.changes).toEqual([]);
    expect(partial.diagnostics).toEqual([
      { code: 'render-unavailable', revision: 'after', evidenceLevel: 'static_tool' },
    ]);
    const distinct = compareHelmCronJobTemplateLabelLoss({
      before: rev('r1', [
        cron(0, 'sync', { namespace: 'a', job: { app: 'x' } }),
        cron(1, 'sync', { namespace: 'b', job: { app: 'x' } }),
      ]),
      after: rev('r2', [
        cron(0, 'sync', { namespace: 'a', pod: { app: 'x' } }),
        cron(1, 'sync', { namespace: 'b', job: { app: 'x' } }),
      ]),
      requiredSelectors: [selector('sync', { app: 'x' }, 'a'), selector('sync', { app: 'x' }, 'b')],
    });
    expect(distinct.changes.map((change) => change.namespace)).toEqual(['a']);
  });

  it('rejects duplicate selectors and malformed normalized input', () => {
    const input = {
      before: rev('r1', []),
      after: rev('r2', []),
      requiredSelectors: [selector('x', { app: 'x' }), selector('x', { app: 'y' })],
    };
    expect(() => compareHelmCronJobTemplateLabelLoss(input)).toThrow('invalid normalized input');
    expect(() =>
      compareHelmCronJobTemplateLabelLoss({
        ...input,
        requiredSelectors: [selector('x', { app: 'x' })],
        after: rev('r2', [cron(0, 'x', { job: { app: 3 } })]),
      }),
    ).toThrow('invalid normalized input');
  });
});
