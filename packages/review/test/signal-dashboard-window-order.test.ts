import { describe, expect, it } from 'vitest';
import { assessSignalWatchDashboardPanels } from '../src/telemetry-dashboard-panels.js';

const scope = { installationId: 17, repositoryId: 23, headSha: 'a'.repeat(40) };
const validWindow = { from: '2026-12-01T23:55:00Z', to: '2026-12-02T00:05:00Z' };

function makeInput(
  window = validWindow,
  overrides?: {
    findingWindow?: { from: string; to: string };
    observationWindow?: { from: string; to: string };
    findingEvidenceLevel?: 'model_inferred' | 'static_tool';
    complete?: boolean;
    observations?: Record<string, unknown>[];
  },
) {
  const findingWindow = overrides?.findingWindow ?? window;
  const observationWindow = overrides?.observationWindow ?? window;
  const finding = {
    id: 'latency-regression',
    headSha: scope.headSha,
    evidenceLevel: overrides?.findingEvidenceLevel ?? 'static_tool',
    dashboardId: 'dashboard-prod',
    dashboardRevision: 'rev-42',
    panelId: 'panel-latency',
    queryRef: 'A',
    comparisonWindow: findingWindow,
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
    comparisonWindow: observationWindow,
    deltas: { p95Ms: 34 },
    tool: 'grafana-comparison',
    tier: 1,
    origin: 'alert',
    outcome: 'reproduced',
    source: 'runtime',
    evidenceLevel: 'runtime_verified',
    evidenceRef: 'grafana-snapshot-42',
  };
  return {
    tenantId: 'tenant-a',
    scope,
    finding,
    complete: overrides?.complete ?? true,
    observations: overrides?.observations ?? [observation],
  };
}

describe('SignalWatch dashboard comparison window ordering', () => {
  it('rejects reversed endpoints on matching finding and observation windows', () => {
    const reversed = { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' };
    expect(() => assessSignalWatchDashboardPanels(makeInput(reversed))).toThrow(
      /comparison window/,
    );
  });

  it('rejects reversed endpoints when offsets invert the lexical order', () => {
    const reversedWithOffset = {
      from: '2026-12-01T00:00:00-05:00',
      to: '2026-12-01T04:00:00Z',
    };
    expect(() => assessSignalWatchDashboardPanels(makeInput(reversedWithOffset))).toThrow(
      /comparison window/,
    );
  });

  it('rejects equal instants with the same or different offsets', () => {
    for (const equalWindow of [
      { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
      { from: '2026-12-01T01:00:00+01:00', to: '2026-12-01T00:00:00Z' },
      { from: '2026-12-01T01:00:00.500+01:00', to: '2026-12-01T00:00:00.5Z' },
      { from: '2026-12-01T00:00:00.0000010Z', to: '2026-12-01T00:00:00.000001Z' },
    ]) {
      expect(() => assessSignalWatchDashboardPanels(makeInput(equalWindow))).toThrow(
        /comparison window/,
      );
    }
  });

  it('rejects an invalid window on either the finding or an unrelated observation', () => {
    const invalid = { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' };
    expect(() =>
      assessSignalWatchDashboardPanels(makeInput(validWindow, { findingWindow: invalid })),
    ).toThrow(/comparison window/);
    expect(() =>
      assessSignalWatchDashboardPanels(makeInput(validWindow, { observationWindow: invalid })),
    ).toThrow(/comparison window/);
    const base = makeInput(validWindow);
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...base,
        observations: [
          base.observations[0],
          {
            ...base.observations[0],
            panelId: 'other-panel',
            evidenceRef: 'grafana-snapshot-43',
            comparisonWindow: invalid,
          },
        ],
      }),
    ).toThrow(/comparison window/);
  });

  it('accepts valid intervals spanning midnight including offset representations', () => {
    for (const window of [
      { from: '2026-12-01T23:59:59Z', to: '2026-12-02T00:00:00Z' },
      { from: '2026-12-01T01:00:00+02:00', to: '2026-12-01T00:30:00Z' },
    ]) {
      expect(assessSignalWatchDashboardPanels(makeInput(window))).toMatchObject({
        evidenceLevel: 'runtime_verified',
        evidenceRefs: ['grafana-snapshot-42'],
      });
    }
  });

  it('preserves sub-millisecond fractional precision when ordering windows', () => {
    for (const validSubMs of [
      { from: '2026-12-01T00:00:00.000001Z', to: '2026-12-01T00:00:00.000002Z' },
      { from: '2026-12-01T00:00:00.1Z', to: '2026-12-01T00:00:00.100000001Z' },
      { from: '2026-12-01T01:00:00.000001+01:00', to: '2026-12-01T00:00:00.000002Z' },
    ]) {
      expect(assessSignalWatchDashboardPanels(makeInput(validSubMs))).toMatchObject({
        evidenceLevel: 'runtime_verified',
        evidenceRefs: ['grafana-snapshot-42'],
      });
    }

    for (const reversedSubMs of [
      { from: '2026-12-01T00:00:00.000002Z', to: '2026-12-01T00:00:00.000001Z' },
      { from: '2026-12-01T00:00:00.100000001Z', to: '2026-12-01T00:00:00.1Z' },
      { from: '2026-12-01T01:00:00.000002+01:00', to: '2026-12-01T00:00:00.000001Z' },
    ]) {
      expect(() => assessSignalWatchDashboardPanels(makeInput(reversedSubMs))).toThrow(
        /comparison window/,
      );
    }
  });

  it('preserves exact window string identity checks for different bindings', () => {
    const result = assessSignalWatchDashboardPanels(
      makeInput(validWindow, {
        findingWindow: { from: '2026-12-01T23:55:00Z', to: '2026-12-02T00:05:00Z' },
        observationWindow: { from: '2026-12-02T00:55:00+01:00', to: '2026-12-02T01:05:00+01:00' },
      }),
    );
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('still rejects stale heads and conflicting evidence references', () => {
    const base = makeInput();
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...base,
        observations: [{ ...base.observations[0], headSha: 'b'.repeat(40) }],
      }),
    ).toThrow(/scope mismatch/);
    expect(() =>
      assessSignalWatchDashboardPanels({
        ...base,
        observations: [
          base.observations[0],
          {
            ...base.observations[0],
            comparisonWindow: {
              from: '2026-12-02T00:55:00+01:00',
              to: '2026-12-02T01:05:00+01:00',
            },
          },
        ],
      }),
    ).toThrow(/conflicting evidence reference/);
  });

  it('retains the finding evidence level for a valid non-reproducing comparison', () => {
    const base = makeInput(validWindow, { findingEvidenceLevel: 'model_inferred' });
    const result = assessSignalWatchDashboardPanels({
      ...base,
      observations: [{ ...base.observations[0], outcome: 'passed' }],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('keeps distinct card and summary text for empty complete versus incomplete snapshots', () => {
    const completeEmpty = assessSignalWatchDashboardPanels(
      makeInput(validWindow, { complete: true, observations: [] }),
    );
    const incompleteEmpty = assessSignalWatchDashboardPanels(
      makeInput(validWindow, { complete: false, observations: [] }),
    );

    expect(completeEmpty.card).toBe('No CI evidence is available for this review.');
    expect(completeEmpty.summary).toBe(completeEmpty.card);
    expect(incompleteEmpty.card).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );
    expect(incompleteEmpty.summary).toBe(incompleteEmpty.card);
    expect(completeEmpty.card).not.toBe(incompleteEmpty.card);
  });
});
