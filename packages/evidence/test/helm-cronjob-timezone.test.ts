import { describe, expect, it } from 'vitest';
import {
  compareHelmCronJobTimeZones,
  type HelmCronJobTimeZoneRender,
} from '../src/helm-cronjob-timezone.js';

const render = (
  revision: string,
  documents: HelmCronJobTimeZoneRender['templates'][number]['documents'],
  completeness: HelmCronJobTimeZoneRender['completeness'] = 'complete',
): HelmCronJobTimeZoneRender => ({
  chart: { name: 'batch', version: '1.0.0' },
  renderRevision: revision,
  completeness,
  templates: [
    {
      path: 'templates/jobs.yaml',
      documents: documents.map((document, index) =>
        index === 0 || document.documentIndex !== 0
          ? document
          : { ...document, documentIndex: index },
      ),
    },
  ],
});
const job = (
  name: string,
  schedule: string,
  timeZone: HelmCronJobTimeZoneRender['templates'][number]['documents'][number]['timeZone'],
  namespace?: string,
) => ({
  documentIndex: 0,
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  name,
  ...(namespace ? { namespace } : {}),
  schedule,
  timeZone,
});

describe('Helm CronJob timezone changes', () => {
  it('reports changed and removed explicit time zones only when schedule is retained', () => {
    const result = compareHelmCronJobTimeZones({
      before: render('r1', [
        job('changed', '0 2 * * *', { status: 'present', value: 'Etc/UTC' }),
        job('removed', '0 3 * * *', { status: 'present', value: 'Europe/Paris' }),
        job('schedule', '0 4 * * *', { status: 'present', value: 'Etc/UTC' }),
      ]),
      after: render('r2', [
        job('changed', '0 2 * * *', { status: 'present', value: 'America/New_York' }),
        job('removed', '0 3 * * *', { status: 'absent' }),
        job('schedule', '0 5 * * *', { status: 'absent' }),
      ]),
    });
    expect(
      result.changes.map(({ name, beforeTimeZone, afterTimeZone }) => ({
        name,
        beforeTimeZone,
        afterTimeZone,
      })),
    ).toEqual([
      { name: 'changed', beforeTimeZone: 'Etc/UTC', afterTimeZone: 'America/New_York' },
      { name: 'removed', beforeTimeZone: 'Europe/Paris', afterTimeZone: undefined },
    ]);
    expect(result.changes[0]?.beforeSource).toEqual({
      templatePath: 'templates/jobs.yaml',
      documentIndex: 0,
    });
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('ignores unchanged declarations even when they move templates', () => {
    const before = render('r1', [
      job('same', '0 2 * * *', { status: 'present', value: 'Etc/UTC' }),
    ]);
    const after: HelmCronJobTimeZoneRender = {
      ...render('r2', []),
      templates: [
        {
          path: 'templates/renamed.yaml',
          documents: [
            {
              ...job('same', '0 2 * * *', { status: 'present', value: 'Etc/UTC' }),
              documentIndex: 7,
            },
          ],
        },
      ],
    };
    expect(compareHelmCronJobTimeZones({ before, after }).changes).toEqual([]);
  });

  it('does not call unknown extraction absent and reports unknown comparisons as unassessed', () => {
    const result = compareHelmCronJobTimeZones({
      before: render('r1', [
        job('unknown', '0 2 * * *', { status: 'unknown' }),
        job('prior-unknown', '0 3 * * *', { status: 'unknown' }),
      ]),
      after: render('r2', [
        job('unknown', '0 2 * * *', { status: 'absent' }),
        job('prior-unknown', '0 3 * * *', { status: 'present', value: 'Etc/UTC' }),
      ]),
    });
    expect(result.changes).toEqual([]);
    expect(result.unassessed.map((item) => item.name)).toEqual(['prior-unknown', 'unknown']);
  });

  it('rejects duplicate identities, namespace collisions and incomplete renders safely', () => {
    const duplicate = compareHelmCronJobTimeZones({
      before: render('r1', [
        job('same', '0 2 * * *', { status: 'present', value: 'Etc/UTC' }),
        { ...job('same', '0 2 * * *', { status: 'present', value: 'Etc/UTC' }), documentIndex: 1 },
      ]),
      after: render('r2', [job('same', '0 2 * * *', { status: 'absent' })]),
    });
    expect(duplicate.changes).toEqual([]);
    expect(duplicate.diagnostics).toContainEqual({
      code: 'duplicate-resource',
      name: 'same',
      evidenceLevel: 'static_tool',
    });

    const namespaces = compareHelmCronJobTimeZones({
      before: render('r1', [
        job('same', '0 2 * * *', { status: 'present', value: 'Etc/UTC' }, 'one'),
        job('same', '0 2 * * *', { status: 'present', value: 'Etc/UTC' }, 'two'),
      ]),
      after: render('r2', [
        job('same', '0 2 * * *', { status: 'absent' }, 'one'),
        job('same', '0 2 * * *', { status: 'absent' }, 'two'),
      ]),
    });
    expect(namespaces.changes).toHaveLength(2);
    expect(namespaces.changes.map((item) => item.namespace)).toEqual(['one', 'two']);

    const partial = compareHelmCronJobTimeZones({
      before: render('r1', [], 'incomplete'),
      after: render('r2', []),
    });
    expect(partial.changes).toEqual([]);
    expect(partial.diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);
  });
});
