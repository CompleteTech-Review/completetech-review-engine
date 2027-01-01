import { describe, expect, it } from 'vitest';
import {
  detectFeedbackAcceptanceDropTimeline,
  type FeedbackAlertTimelineRequest,
} from '../src/feedback-alert-timeline.js';
import type { FeedbackAlertFinding, FeedbackAlertRun } from '../src/feedback-alerts.js';

const tenantId = 'tenant-alpha';
const boundaries = [
  '2026-11-03T12:00:00Z',
  '2026-11-03T13:00:00Z',
  '2026-11-03T14:00:00Z',
  '2026-11-03T15:00:00Z',
];

function finding(findingId: string, modelRevision = 'rev-1'): FeedbackAlertFinding {
  return {
    tenantId,
    findingId,
    reviewRunId: 'run-1',
    agentId: 'agent',
    modelProvenance: {
      reviewRunId: 'run-1',
      provider: 'provider',
      model: 'model',
      modelRevision,
    },
  };
}

function run(): FeedbackAlertRun {
  return { tenantId, reviewRunId: 'run-1', preset: 'preset' };
}

function signal(findingId: string, kind: string, occurredAt: string, id: string) {
  return {
    findingId,
    reviewRunId: 'run-1',
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'user-1',
    occurredAt,
    idempotencyKey: id,
  };
}

function request(signals: unknown[], extra: Partial<FeedbackAlertTimelineRequest> = {}) {
  return {
    tenantId,
    findings: ['f1', 'f2', 'f3', 'f4'].map((id) => finding(id)),
    signals,
    runs: [run()],
    boundaries,
    options: { tolerance: 0.1, minimumDecisions: 2 },
    ...extra,
  } satisfies FeedbackAlertTimelineRequest;
}

function progression() {
  return [
    ...['f1', 'f2', 'f3', 'f4'].map((id, i) =>
      signal(id, 'thumbs_up', `2026-11-03T11:0${i}:00Z`, `accept-${id}`),
    ),
    signal('f1', 'dismiss', '2026-11-03T12:30:00Z', 'drop-1'),
    signal('f2', 'dismiss', '2026-11-03T12:31:00Z', 'drop-2'),
    signal('f1', 'thumbs_up', '2026-11-03T13:30:00Z', 'recover-1'),
    signal('f2', 'thumbs_up', '2026-11-03T13:31:00Z', 'recover-2'),
    signal('f3', 'dismiss', '2026-11-03T14:30:00Z', 'drop-again-1'),
    signal('f4', 'dismiss', '2026-11-03T14:31:00Z', 'drop-again-2'),
  ];
}

describe('feedback acceptance drop timeline', () => {
  it('reports a drop, recovery, then a second drop with per-interval finding IDs', () => {
    const result = detectFeedbackAcceptanceDropTimeline(request(progression()));
    expect(result.boundaries).toEqual(boundaries);
    expect(result.intervals.map(({ candidates }) => candidates.length)).toEqual([1, 0, 1]);
    expect(result.intervals[0]?.candidates[0]?.findingIds).toEqual(['f1', 'f2']);
    expect(result.intervals[2]?.candidates[0]?.findingIds).toEqual(['f3', 'f4']);
  });

  it('orders inputs by precise instant, handles offsets, and ignores feedback after the final boundary', () => {
    const offsetBoundaries = [
      '2026-11-03T10:00:00-02:00',
      '2026-11-03T13:00:00-01:00',
      '2026-11-03T16:00:00-01:00',
    ];
    const signals = [
      signal('f1', 'thumbs_up', '2026-11-03T11:00:00Z', 'a1'),
      signal('f2', 'thumbs_up', '2026-11-03T11:00:00Z', 'a2'),
      signal('f1', 'dismiss', '2026-11-03T12:30:00Z', 'd1'),
      signal('f2', 'dismiss', '2026-11-03T12:31:00Z', 'd2'),
      signal('f3', 'thumbs_up', '2026-11-03T14:00:00Z', 'late1'),
      signal('f4', 'thumbs_up', '2026-11-03T14:01:00Z', 'late2'),
      signal('f1', 'thumbs_up', '2026-11-03T17:00:00Z', 'too-late'),
    ];
    const result = detectFeedbackAcceptanceDropTimeline(
      request(signals, { boundaries: [...offsetBoundaries].reverse() }),
    );
    expect(result.boundaries).toEqual([
      '2026-11-03T12:00:00Z',
      '2026-11-03T14:00:00Z',
      '2026-11-03T17:00:00Z',
    ]);
    expect(result.intervals[0]?.candidates[0]?.findingIds).toEqual(['f1', 'f2']);
    expect(result.intervals[1]?.candidates).toEqual([]);
  });

  it('does not bridge a sparse middle observation or compare across model revisions', () => {
    const sparse = detectFeedbackAcceptanceDropTimeline(
      request(
        [
          signal('f1', 'resolve', '2026-11-03T11:00:00Z', 's1'),
          signal('f2', 'resolve', '2026-11-03T11:01:00Z', 's2'),
          signal('f1', 'reopen', '2026-11-03T13:30:00Z', 's3'),
          signal('f2', 'reopen', '2026-11-03T13:31:00Z', 's4'),
          signal('f1', 'dismiss', '2026-11-03T14:30:00Z', 's5'),
          signal('f2', 'dismiss', '2026-11-03T14:31:00Z', 's6'),
        ],
        { boundaries: boundaries.slice(0, 3) },
      ),
    );
    expect(sparse.intervals.map(({ candidates }) => candidates)).toEqual([[], []]);

    const revisionChanged = detectFeedbackAcceptanceDropTimeline(
      request(progression(), {
        findings: [
          finding('f1', 'rev-1'),
          finding('f2', 'rev-1'),
          finding('f3', 'rev-2'),
          finding('f4', 'rev-2'),
        ],
      }),
    );
    expect(revisionChanged.intervals[0]?.candidates[0]).toMatchObject({
      previous: { modelRevision: 'rev-1' },
      current: { modelRevision: 'rev-1' },
      findingIds: ['f1', 'f2'],
    });
    expect(revisionChanged.intervals[2]?.candidates[0]).toMatchObject({
      previous: { modelRevision: 'rev-2' },
      current: { modelRevision: 'rev-2' },
      findingIds: ['f3', 'f4'],
    });
  });

  it('is stable when boundaries and snapshot arrays are reordered', () => {
    const signals = progression();
    const forward = detectFeedbackAcceptanceDropTimeline(request(signals));
    const reversed = detectFeedbackAcceptanceDropTimeline(
      request([...signals].reverse(), {
        findings: [...['f1', 'f2', 'f3', 'f4'].map((id) => finding(id))].reverse(),
        runs: [run()].reverse(),
        boundaries: [...boundaries].reverse(),
      }),
    );
    expect(reversed).toEqual(forward);
  });

  it('rejects duplicate instants across offset spellings, tenant mismatches, and excessive replay work', () => {
    expect(() =>
      detectFeedbackAcceptanceDropTimeline(
        request([], { boundaries: [boundaries[0]!, '2026-11-03T07:00:00-05:00', boundaries[1]!] }),
      ),
    ).toThrow();
    expect(() =>
      detectFeedbackAcceptanceDropTimeline(
        request([], { findings: [finding('foreign'), { ...finding('other'), tenantId: 'other' }] }),
      ),
    ).toThrow();
    expect(() =>
      detectFeedbackAcceptanceDropTimeline(
        request([], {
          boundaries: Array.from({ length: 101 }, (_, index) =>
            new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
          ),
        }),
      ),
    ).toThrow();
    expect(() =>
      detectFeedbackAcceptanceDropTimeline(
        request(Array(20_000).fill({}), {
          boundaries: Array.from({ length: 51 }, (_, index) =>
            new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
          ),
        }),
      ),
    ).toThrow();
    expect(() => detectFeedbackAcceptanceDropTimeline(request([], { tenantId: ' ' }))).toThrow();
  });
});
