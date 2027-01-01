import { describe, expect, it } from 'vitest';
import { assessSignalWatchDashboardQueryRevisionBinding } from '../src/dashboard-query-revision-binding.js';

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
  queryRevisionId: 'query-rev-7',
  dataSourceId: 'datasource-prod',
  comparisonWindow: window,
};
const observation = {
  ...scope,
  tenantId: 'tenant-a',
  findingId: finding.id,
  dashboardId: finding.dashboardId,
  dashboardRevision: finding.dashboardRevision,
  panelId: finding.panelId,
  queryRef: finding.queryRef,
  queryRevisionId: finding.queryRevisionId,
  dataSourceId: finding.dataSourceId,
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

describe('SignalWatch dashboard query revision binding', () => {
  it('accepts only a matching query revision and data source while preserving runtime ranking', () => {
    expect(assessSignalWatchDashboardQueryRevisionBinding(input)).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: [observation.evidenceRef],
    });
    for (const change of [
      { dataSourceId: 'datasource-other' },
      { queryRevisionId: 'query-rev-8' },
      { queryRef: 'B' },
    ]) {
      expect(
        assessSignalWatchDashboardQueryRevisionBinding({
          ...input,
          observations: [{ ...observation, ...change }],
        }),
      ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    }
  });

  it('withholds comparisons when either query revision is absent', () => {
    const absentExpected = { ...finding, queryRevisionId: undefined };
    const absentObserved = { ...observation, queryRevisionId: undefined };
    for (const [nextFinding, nextObservation] of [
      [absentExpected, observation],
      [finding, absentObserved],
    ]) {
      expect(
        assessSignalWatchDashboardQueryRevisionBinding({
          ...input,
          finding: nextFinding,
          observations: [nextObservation],
        }),
      ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    }
  });

  it('binds reused query references to data source and selected panel independently', () => {
    const otherPanel = {
      ...observation,
      panelId: 'panel-throughput',
      evidenceRef: 'grafana-snapshot-other-panel',
    };
    const otherSource = {
      ...observation,
      dataSourceId: 'datasource-staging',
      evidenceRef: 'grafana-snapshot-other-source',
    };
    const secondMatch = { ...observation, evidenceRef: 'grafana-snapshot-second-match' };
    expect(
      assessSignalWatchDashboardQueryRevisionBinding({
        ...input,
        observations: [otherPanel, otherSource, observation, secondMatch],
      }),
    ).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: [observation.evidenceRef, secondMatch.evidenceRef],
    });
  });

  it('rejects conflicting references, tenant mismatch and stale repository scope', () => {
    expect(() =>
      assessSignalWatchDashboardQueryRevisionBinding({
        ...input,
        observations: [observation, { ...observation, dataSourceId: 'datasource-other' }],
      }),
    ).toThrow(/conflicting evidence reference/);
    expect(() =>
      assessSignalWatchDashboardQueryRevisionBinding({
        ...input,
        observations: [{ ...observation, tenantId: 'tenant-b' }],
      }),
    ).toThrow(/tenant mismatch/);
    for (const change of [
      { installationId: 99 },
      { repositoryId: 99 },
      { headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        assessSignalWatchDashboardQueryRevisionBinding({
          ...input,
          observations: [{ ...observation, ...change }],
        }),
      ).toThrow(/scope mismatch/);
    }
  });

  it('keeps stronger findings and existing absent evidence wording', () => {
    expect(
      assessSignalWatchDashboardQueryRevisionBinding({
        ...input,
        finding: { ...finding, evidenceLevel: 'model_inferred' },
        observations: [{ ...observation, queryRevisionId: 'changed' }],
      }),
    ).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    const absent = assessSignalWatchDashboardQueryRevisionBinding({ ...input, observations: [] });
    expect(absent.card).toBe('No CI evidence is available for this review.');
    expect(absent.summary).toBe(absent.card);
  });
});
