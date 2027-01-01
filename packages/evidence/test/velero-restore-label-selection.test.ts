import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreLabelSelection,
  type VeleroRestoreLabelSelectionInput,
} from '../src/velero-restore-label-selection.js';

const ref = (namespace = 'payments', name = 'api', uid = 'pod-1') => ({
  namespace,
  kind: 'Pod',
  name,
  uid,
});
const base = (): VeleroRestoreLabelSelectionInput => ({
  baselineRestore: {
    clusterId: 'cluster-a',
    namespace: 'velero',
    name: 'restore-a',
    uid: 'restore-uid',
    backupUid: 'backup-uid',
  },
  currentRestore: {
    clusterId: 'cluster-a',
    namespace: 'velero',
    name: 'restore-a',
    uid: 'restore-uid',
    backupUid: 'backup-uid',
  },
  backup: { clusterId: 'cluster-a', namespace: 'velero', name: 'backup-a', uid: 'backup-uid' },
  baselineSelector: { matchLabels: { app: 'api', tier: 'prod' }, matchExpressions: [] },
  currentSelector: {
    matchLabels: { app: 'api' },
    matchExpressions: [{ key: 'tier', operator: 'In', values: ['dev'] }],
  },
  baselineNamespaceFilter: { mode: 'include', namespaces: ['payments'] },
  currentNamespaceFilter: { mode: 'include', namespaces: ['payments'] },
  previouslyIncluded: [ref()],
  archivedResources: [{ ...ref(), labels: { app: 'api', tier: 'prod' } }],
  backupInventoryComplete: true,
});

describe('reviewVeleroRestoreLabelSelection', () => {
  it('reports a selector loss only for the previously included archived identity', () => {
    expect(reviewVeleroRestoreLabelSelection(base())).toMatchObject({
      status: 'complete',
      selectionLosses: [ref()],
      absentAtBackup: [],
    });
  });
  it('handles an absent label as not matching In and matching DoesNotExist', () => {
    const input = base();
    input.archivedResources = [{ ...ref(), labels: { app: 'api' } }];
    expect(reviewVeleroRestoreLabelSelection(input).selectionLosses).toEqual([]);
    input.baselineSelector = {
      matchLabels: {},
      matchExpressions: [{ key: 'tier', operator: 'DoesNotExist' }],
    };
    input.currentSelector = {
      matchLabels: {},
      matchExpressions: [{ key: 'tier', operator: 'In', values: ['prod'] }],
    };
    expect(reviewVeleroRestoreLabelSelection(input).selectionLosses).toEqual([ref()]);
  });
  it('does not create a loss for equivalent reordered selectors', () => {
    const input = base();
    input.currentSelector = { matchLabels: { tier: 'prod', app: 'api' }, matchExpressions: [] };
    input.baselineSelector = { matchLabels: { app: 'api', tier: 'prod' }, matchExpressions: [] };
    expect(reviewVeleroRestoreLabelSelection(input).selectionLosses).toEqual([]);
  });
  it('keeps an unchanged namespace filter from producing a label loss outside its scope', () => {
    const input = base();
    input.previouslyIncluded = [ref('other')];
    input.archivedResources = [{ ...ref('other'), labels: { app: 'api', tier: 'prod' } }];
    expect(reviewVeleroRestoreLabelSelection(input).selectionLosses).toEqual([]);
  });
  it('does not match the same resource name in another namespace', () => {
    const input = base();
    input.archivedResources = [{ ...ref('other'), labels: { app: 'api', tier: 'prod' } }];
    expect(reviewVeleroRestoreLabelSelection(input).absentAtBackup).toEqual([ref()]);
  });
  it('separates absent inventory records and marks an incomplete inventory inconclusive', () => {
    const input = base();
    input.archivedResources = [];
    input.backupInventoryComplete = false;
    expect(reviewVeleroRestoreLabelSelection(input)).toMatchObject({
      status: 'inconclusive',
      selectionLosses: [],
      absentAtBackup: [ref()],
    });
  });

  it('requires the retained restore snapshots to bind to the same backup UID', () => {
    const input = base();
    input.currentRestore = { ...input.currentRestore, backupUid: 'another-backup' };
    expect(() => reviewVeleroRestoreLabelSelection(input)).toThrow('invalid normalized input');
  });
  it('sorts multiple findings by stable resource identity', () => {
    const input = base();
    input.previouslyIncluded = [ref('payments', 'zeta', 'z'), ref('payments', 'alpha', 'a')];
    input.archivedResources = input.previouslyIncluded.map((item) => ({
      ...item,
      labels: { app: 'api', tier: 'prod' },
    }));
    expect(
      reviewVeleroRestoreLabelSelection(input).selectionLosses.map((item) => item.name),
    ).toEqual(['alpha', 'zeta']);
  });
  it('does not attribute unsupported selector combinations or a changed namespace filter', () => {
    const input = base();
    input.currentSelector = {
      matchLabels: { app: 'api' },
      matchExpressions: [{ key: 'app', operator: 'Exists' }],
    };
    expect(reviewVeleroRestoreLabelSelection(input)).toMatchObject({
      status: 'inconclusive',
      selectionLosses: [],
    });
    input.currentSelector = base().currentSelector;
    input.currentNamespaceFilter = { mode: 'exclude', namespaces: [] };
    expect(reviewVeleroRestoreLabelSelection(input)).toMatchObject({
      status: 'inconclusive',
      selectionLosses: [],
    });
  });
});
