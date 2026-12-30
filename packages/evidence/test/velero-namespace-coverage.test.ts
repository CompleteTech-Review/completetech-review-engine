import { describe, expect, it } from 'vitest';
import {
  reviewVeleroNamespaceCoverage,
  type VeleroNamespaceSchedule,
} from '../src/velero-namespace-coverage.js';

const required = (namespace: string, clusterId = 'cluster-a', revision = 'rev-1') => ({
  clusterId,
  revision,
  namespace,
});

const schedule = (overrides: Partial<VeleroNamespaceSchedule> = {}): VeleroNamespaceSchedule => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  namespace: 'velero',
  name: 'daily',
  selectionMode: 'include',
  extractionComplete: true,
  includedNamespaces: ['payments'],
  excludedNamespaces: [],
  ...overrides,
});

describe('reviewVeleroNamespaceCoverage', () => {
  it('reports explicit inclusion and definite exclusion with schedule coordinates', () => {
    const report = reviewVeleroNamespaceCoverage({
      requiredNamespaces: [required('payments'), required('scratch')],
      schedules: [schedule({ excludedNamespaces: ['scratch'] })],
    });

    expect(report.assessments).toEqual([
      {
        ...required('payments'),
        status: 'selected',
        selectedSchedules: [
          { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'daily' },
        ],
        excludedSchedules: [],
        unknownSchedules: [],
        evidenceLevel: 'model_inferred',
      },
      {
        ...required('scratch'),
        status: 'excluded',
        selectedSchedules: [],
        excludedSchedules: [
          { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'daily' },
        ],
        unknownSchedules: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('scopes schedules to the required cluster and revision', () => {
    const report = reviewVeleroNamespaceCoverage({
      requiredNamespaces: [required('payments')],
      schedules: [schedule({ clusterId: 'cluster-b' }), schedule({ revision: 'rev-2' })],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      selectedSchedules: [],
      excludedSchedules: [],
      unknownSchedules: [],
    });
  });

  it('does not choose between contradictory declarations for one schedule identity', () => {
    const report = reviewVeleroNamespaceCoverage({
      requiredNamespaces: [required('payments')],
      schedules: [schedule(), schedule({ includedNamespaces: ['other'] })],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      selectedSchedules: [],
      unknownSchedules: [
        { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'daily' },
      ],
    });
    expect(report.conflicts).toHaveLength(1);
  });

  it('keeps exclude-mode conflicts uncertain beside another schedule exclusion', () => {
    const report = reviewVeleroNamespaceCoverage({
      requiredNamespaces: [required('payments')],
      schedules: [
        schedule({ selectionMode: 'exclude', includedNamespaces: [], excludedNamespaces: [] }),
        schedule({
          selectionMode: 'exclude',
          includedNamespaces: [],
          excludedNamespaces: ['other-ns'],
        }),
        schedule({
          name: 'other',
          includedNamespaces: [],
          excludedNamespaces: ['payments'],
        }),
      ],
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      excludedSchedules: [
        { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'other' },
      ],
      unknownSchedules: [
        { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'daily' },
      ],
    });
  });

  it('keeps explicitly excluded namespaces unknown for unsupported or incomplete extraction', () => {
    const report = reviewVeleroNamespaceCoverage({
      requiredNamespaces: [required('payments')],
      schedules: [
        schedule({ selectionMode: 'unsupported', excludedNamespaces: ['payments'] }),
        schedule({
          name: 'partial',
          extractionComplete: false,
          excludedNamespaces: ['payments'],
        }),
      ],
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      excludedSchedules: [],
      unknownSchedules: [
        { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'daily' },
        { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'partial' },
      ],
    });
  });

  it('keeps partial extraction and unsupported selection modes unknown', () => {
    const report = reviewVeleroNamespaceCoverage({
      requiredNamespaces: [required('payments')],
      schedules: [
        schedule({ extractionComplete: false, includedNamespaces: [] }),
        schedule({ namespace: 'velero-2', selectionMode: 'unsupported', includedNamespaces: [] }),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      unknownSchedules: [
        { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero', name: 'daily' },
        { clusterId: 'cluster-a', revision: 'rev-1', namespace: 'velero-2', name: 'daily' },
      ],
    });
  });

  it('does not mutate inputs and sorts deterministically', () => {
    const input = { requiredNamespaces: [required('z'), required('a')], schedules: [schedule()] };
    const before = structuredClone(input);
    expect(reviewVeleroNamespaceCoverage(input)).toEqual(reviewVeleroNamespaceCoverage(input));
    expect(input).toEqual(before);
  });
});
