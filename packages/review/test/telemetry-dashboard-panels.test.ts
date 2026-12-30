import { describe, expect, it } from 'vitest';
import { assessSignalWatchDashboardPanels } from '../src/telemetry-dashboard-panels.js';

const scope = { installationId: 17, repositoryId: 23, headSha: 'a'.repeat(40) };
const window = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' };
const finding = {
  id: 'latency-regression',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool',
  dashboardId: 'dashboard-prod',
  dashboardRevision: 'rev-42',
  panelId: 'panel-latency',
  queryRef: 'A',
  comparisonWindow: window,
};
const observation = {
  ...scope,
  tenantId: 'tenant-a',
  findingId: finding.id,
  dashboardId: finding.dashboardId,
  dashboardRevision: finding.dashboardRevision,
  panelId: finding.panelId,
  panelName: 'Request latency',
  queryRef: finding.queryRef,
  comparisonWindow: window,
  deltas: { p95Ms: 34 },
  tool: 'grafana-comparison',
  tier: 1,
  origin: 'alert',
  outcome: 'reproduced',
  source: 'runtime',
  evidenceLevel: 'runtime_verified',
  evidenceRef: 'grafana-snapshot-42',
};
const input = {
  tenantId: 'tenant-a',
  scope,
  finding,
  complete: true,
  observations: [observation],
};

describe('SignalWatch Grafana dashboard panel evidence', () => {
  it('binds evidence to stable dashboard, revision, panel, query and comparison window IDs', () => {
    expect(assessSignalWatchDashboardPanels(input)).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['grafana-snapshot-42'],
    });
    expect(
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [{ ...observation, panelName: 'Latency (renamed)' }],
      }).evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('does not let an identically named panel on another dashboard or revision match', () => {
    for (const change of [
      { dashboardId: 'dashboard-other' },
      { dashboardRevision: 'rev-41' },
      { panelId: 'panel-other' },
      { queryRef: 'B' },
    ]) {
      const result = assessSignalWatchDashboardPanels({
        ...input,
        observations: [{ ...observation, ...change, panelName: 'Request latency' }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('rejects conflicting evidence references and mismatched comparison windows', () => {
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [
          observation,
          { ...observation, evidenceRef: observation.evidenceRef, queryRef: 'B' },
        ],
      }),
    ).toThrow(/conflicting evidence reference/);
    expect(
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [
          {
            ...observation,
            comparisonWindow: { from: window.from, to: '2026-12-03T00:00:00Z' },
          },
        ],
      }).evidenceLevel,
    ).toBe('static_tool');
  });

  it('uses the trusted tenant and rejects observations from another tenant', () => {
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [{ ...observation, tenantId: 'tenant-b' }],
      }),
    ).toThrow(/tenant mismatch/);
  });

  it('rejects stale heads and preserves incomplete CI card and summary behavior', () => {
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [{ ...observation, headSha: 'b'.repeat(40) }],
      }),
    ).toThrow(/scope mismatch/);
    const unavailable = assessSignalWatchDashboardPanels({
      ...input,
      complete: false,
      observations: [],
    });
    expect(unavailable.evidenceLevel).toBe('static_tool');
    expect(unavailable.card).toContain('CI evidence availability is unknown.');
    expect(unavailable.card).toContain('incomplete');
    expect(unavailable.summary).toBe(unavailable.card);
  });

  it('does not infer outcome or source attestations from displayed deltas', () => {
    expect(
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [{ ...observation, outcome: 'passed', deltas: { p95Ms: 9999 } }],
      }).evidenceLevel,
    ).toBe('static_tool');
  });
  it('reports unrelated observations as available and validates their scope', () => {
    for (const change of [
      { dashboardId: 'other' },
      { dashboardRevision: 'other' },
      { panelId: 'other' },
      { queryRef: 'other' },
      { comparisonWindow: { ...window, to: '2026-12-03T00:00:00Z' } },
    ]) {
      for (const complete of [true, false]) {
        const result = assessSignalWatchDashboardPanels({
          ...input,
          complete,
          observations: [{ ...observation, ...change }],
        });
        expect(result.evidenceLevel).toBe('static_tool');
        expect(result.evidenceRefs).toEqual([]);
        expect(result.card).toBe(
          complete
            ? 'CI evidence is available, but none reproduces this finding.'
            : 'No result in the available records reproduces this finding. The snapshot is incomplete.',
        );
        expect(result.summary).toBe(result.card);
      }
    }
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [{ ...observation, panelId: 'other', tenantId: 'other' }],
      }),
    ).toThrow(/tenant mismatch/);
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...input,
        observations: [{ ...observation, panelId: 'other', headSha: 'b'.repeat(40) }],
      }),
    ).toThrow(/scope mismatch/);
  });
});
