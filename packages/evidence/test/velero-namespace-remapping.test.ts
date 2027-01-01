import { describe, expect, it } from 'vitest';
import {
  reviewVeleroNamespaceRemapping,
  type VeleroRestorePlan,
  type VeleroSourceNamespaceInventory,
} from '../src/velero-namespace-remapping.js';

const location = (line: number) => ({ file: 'restore.yaml', line });
const inventory = (
  namespaces: string[],
  overrides: Partial<VeleroSourceNamespaceInventory> = {},
): VeleroSourceNamespaceInventory => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  complete: true,
  namespaces,
  ...overrides,
});
const plan = (overrides: Partial<VeleroRestorePlan> = {}): VeleroRestorePlan => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  planId: 'restore-a',
  selectionMode: 'include',
  extractionComplete: true,
  includedNamespaces: ['source-a', 'source-b'],
  excludedNamespaces: [],
  defaultMapping: 'identity',
  mappings: [
    { sourceNamespace: 'source-a', destinationNamespace: 'target', source: location(10) },
    { sourceNamespace: 'source-b', destinationNamespace: 'target', source: location(20) },
  ],
  ...overrides,
});
const review = (
  plans: VeleroRestorePlan[],
  inventories: VeleroSourceNamespaceInventory[] = [inventory(['source-a', 'source-b'])],
) => reviewVeleroNamespaceRemapping({ plans, inventories });

describe('reviewVeleroNamespaceRemapping', () => {
  it('reports distinct included sources newly converging on one destination with locations', () => {
    const report = review([plan()]);
    expect(report.findings).toEqual([
      expect.objectContaining({
        clusterId: 'cluster-a',
        revision: 'rev-1',
        planId: 'restore-a',
        destinationNamespace: 'target',
        sources: [
          { namespace: 'source-a', mapping: 'remapped', locations: [location(10)] },
          { namespace: 'source-b', mapping: 'remapped', locations: [location(20)] },
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(report.findings[0]?.message).not.toMatch(/data loss/i);
  });

  it('accepts a clean one-to-one rename', () => {
    const report = review([
      plan({
        includedNamespaces: ['source-a'],
        mappings: [
          { sourceNamespace: 'source-a', destinationNamespace: 'renamed-a', source: location(10) },
        ],
      }),
    ]);
    expect(report.findings).toEqual([]);
    expect(report.assessments).toMatchObject([{ sourceNamespace: 'source-a', status: 'mapped' }]);
  });

  it('detects a remapped source colliding with a confirmed unchanged namespace', () => {
    const report = review(
      [
        plan({
          includedNamespaces: ['source-a', 'target'],
          mappings: [
            { sourceNamespace: 'source-a', destinationNamespace: 'target', source: location(10) },
          ],
        }),
      ],
      [inventory(['source-a', 'target'])],
    );
    expect(report.findings[0]?.sources).toEqual([
      { namespace: 'source-a', mapping: 'remapped', locations: [location(10)] },
      { namespace: 'target', mapping: 'identity', locations: [] },
    ]);
  });

  it('does not report known exclusions and keeps plans and clusters isolated', () => {
    const report = review([
      plan({ includedNamespaces: ['source-a'], excludedNamespaces: ['source-b'] }),
      plan({ planId: 'restore-b' }),
      plan({ clusterId: 'cluster-b', planId: 'restore-c' }),
    ]);
    expect(report.findings).toHaveLength(2);
    expect(
      report.assessments.find((a) => a.planId === 'restore-a' && a.sourceNamespace === 'source-b'),
    ).toMatchObject({ status: 'excluded' });
  });

  it('distinguishes a missing inventory and leaves implicit identity unresolved', () => {
    const report = review([plan({ includedNamespaces: ['source-a'], mappings: [] })], []);
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'inventory-unavailable',
    });
  });

  it('keeps unresolved defaults unknown even with an inventory', () => {
    const report = review([
      plan({ includedNamespaces: ['source-a'], mappings: [], defaultMapping: 'unresolved' }),
    ]);
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'unresolved-default',
    });
  });

  it('reports conflicting duplicate mappings and does not choose a destination', () => {
    const report = review([
      plan({
        includedNamespaces: ['source-a', 'source-b'],
        mappings: [
          { sourceNamespace: 'source-a', destinationNamespace: 'one', source: location(10) },
          { sourceNamespace: 'source-a', destinationNamespace: 'two', source: location(11) },
          { sourceNamespace: 'source-b', destinationNamespace: 'one', source: location(20) },
        ],
      }),
    ]);
    expect(report.conflicts).toMatchObject([
      { sourceNamespace: 'source-a', reason: 'conflicting-mappings' },
    ]);
    expect(report.assessments.find((a) => a.sourceNamespace === 'source-a')).toMatchObject({
      status: 'unknown',
    });
    expect(report.findings).toEqual([]);
  });

  it('keeps incomplete inventory and unsupported selection uncertain', () => {
    expect(
      review(
        [plan({ selectionMode: 'exclude', includedNamespaces: [], excludedNamespaces: [] })],
        [inventory(['source-a', 'source-b'], { complete: false })],
      ).assessments.every((a) => a.status === 'unknown'),
    ).toBe(true);
    expect(
      review([plan({ selectionMode: 'unsupported' })]).assessments.every(
        (a) => a.status === 'unknown',
      ),
    ).toBe(true);
    expect(
      review([plan({ extractionComplete: false })]).assessments.every(
        (a) => a.status === 'unknown',
      ),
    ).toBe(true);
  });

  it('is order independent and rejects malformed inputs without echoing them', () => {
    const inputPlans = [plan()];
    const inventories = [inventory(['source-b', 'source-a'])];
    const forward = review(inputPlans, inventories);
    const reversed = review([...inputPlans].reverse(), [inventory(['source-a', 'source-b'])]);
    expect(forward).toEqual(reversed);
    expect(() => review([plan({ includedNamespaces: ['bad namespace'] })])).toThrow(
      'invalid normalized input',
    );
  });

  it('treats corrected mappings as clean after the collision is removed', () => {
    const report = review([
      plan({
        mappings: [
          { sourceNamespace: 'source-a', destinationNamespace: 'target-a', source: location(10) },
          { sourceNamespace: 'source-b', destinationNamespace: 'target-b', source: location(20) },
        ],
      }),
    ]);
    expect(report.findings).toEqual([]);
    expect(report.assessments.every((a) => a.status === 'mapped')).toBe(true);
  });
});
