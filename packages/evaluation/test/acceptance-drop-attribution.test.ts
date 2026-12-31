import { describe, expect, it } from 'vitest';
import { attributeFeedbackAcceptanceDrops } from '../src/acceptance-drop-attribution.js';
import {
  FeedbackAlertError,
  type FeedbackAlertFinding,
  type FeedbackAlertRun,
} from '../src/feedback-alerts.js';

const tenantId = 'tenant-a';
const t1 = '2026-11-03T12:00:00Z';
const t2 = '2026-11-03T13:00:00Z';

function finding(
  findingId: string,
  modelProvenance: FeedbackAlertFinding['modelProvenance'] = {
    reviewRunId: 'run-1',
    provider: 'provider-a',
    model: 'model-a',
    modelRevision: 'rev-1',
  },
): FeedbackAlertFinding {
  return { tenantId, findingId, reviewRunId: 'run-1', agentId: 'agent-a', modelProvenance };
}

function signal(
  findingId: string,
  kind: string,
  occurredAt: string,
  idempotencyKey = `${findingId}-${kind}-${occurredAt}`,
) {
  return {
    findingId,
    reviewRunId: 'run-1',
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'user-1',
    occurredAt,
    idempotencyKey,
  };
}

function request(
  findings: FeedbackAlertFinding[],
  signals: unknown[],
  runs: FeedbackAlertRun[] = [{ tenantId, reviewRunId: 'run-1', preset: 'standard' }],
) {
  return {
    tenantId,
    findings,
    signals,
    runs,
    boundaries: [t1, t2] as [string, string],
    options: { tolerance: 0.1, minimumDecisions: 3 },
  };
}

describe('attributeFeedbackAcceptanceDrops', () => {
  it('reports first decisions, reversals, offsetting changes, and repeated signals with reconciled counts', () => {
    const findings = [
      finding('reverse'),
      finding('first-reject'),
      finding('offset'),
      finding('steady'),
    ];
    const repeated = signal('reverse', 'thumbs_up', '2026-11-03T11:00:00Z', 'same-up');
    const result = attributeFeedbackAcceptanceDrops(
      request(findings, [
        repeated,
        { ...repeated },
        signal('offset', 'thumbs_down', '2026-11-03T11:10:00Z'),
        signal('steady', 'thumbs_up', '2026-11-03T11:15:00Z'),
        signal('reverse', 'dismiss', '2026-11-03T12:10:00Z'),
        signal('first-reject', 'false_positive', '2026-11-03T12:20:00Z'),
        signal('offset', 'thumbs_up', '2026-11-03T12:30:00Z'),
      ]),
    );
    expect(result.breakdowns).toHaveLength(1);
    const breakdown = result.breakdowns[0]!;
    expect(breakdown).toMatchObject({
      agentId: 'agent-a',
      preset: 'standard',
      provider: 'provider-a',
      modelRevision: 'rev-1',
    });
    expect(breakdown.transitions).toEqual(
      expect.arrayContaining([
        { from: 'accepted', to: 'rejected', count: 1, findingIds: ['reverse'] },
        { from: 'undetermined', to: 'rejected', count: 1, findingIds: ['first-reject'] },
        { from: 'rejected', to: 'accepted', count: 1, findingIds: ['offset'] },
        { from: 'accepted', to: 'accepted', count: 1, findingIds: ['steady'] },
      ]),
    );
    expect(breakdown.firstDecisions).toEqual({
      accepted: 0,
      rejected: 1,
      findingIds: ['first-reject'],
    });
    expect(breakdown.reversals).toEqual({
      acceptedToRejected: 1,
      rejectedToAccepted: 1,
      acceptedToRejectedFindingIds: ['reverse'],
      rejectedToAcceptedFindingIds: ['offset'],
    });
    expect(breakdown.transitions.reduce((sum, entry) => sum + entry.count, 0)).toBe(4);
  });

  it('does not emit a breakdown for null model metadata', () => {
    const findings = [finding('a', null), finding('b', null), finding('c', null)];
    const result = attributeFeedbackAcceptanceDrops(
      request(findings, [
        signal('a', 'thumbs_up', '2026-11-03T11:00:00Z'),
        signal('b', 'thumbs_up', '2026-11-03T11:10:00Z'),
        signal('c', 'thumbs_down', '2026-11-03T11:20:00Z'),
        signal('a', 'dismiss', '2026-11-03T12:10:00Z'),
        signal('b', 'dismiss', '2026-11-03T12:20:00Z'),
      ]),
    );
    expect(result.breakdowns).toEqual([]);
  });

  it('rejects tenant mismatches before producing attribution', () => {
    expect(() =>
      attributeFeedbackAcceptanceDrops(request([{ ...finding('a'), tenantId: 'tenant-b' }], [])),
    ).toThrow(FeedbackAlertError);
  });
});
