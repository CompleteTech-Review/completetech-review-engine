import { describe, expect, it } from 'vitest';
import {
  formatFeedbackAcceptanceDropNotification,
  type AuthorizedFeedbackFindingReference,
} from '../src/feedback-alert-notification.js';
import {
  detectFeedbackAcceptanceDrops,
  type FeedbackAlertFinding,
  type FeedbackAlertRun,
} from '../src/feedback-alerts.js';

const previousAt = '2026-11-03T12:00:00Z';
const currentAt = '2026-11-03T13:00:00Z';
const tenantId = 'tenant-a';

function makeDrop(tenant: string, revision: string, findingIds: string[], dropAll = false) {
  const runId = `run-${revision}`;
  const findings: FeedbackAlertFinding[] = findingIds.map((findingId) => ({
    tenantId: tenant,
    findingId,
    reviewRunId: runId,
    agentId: 'agent-a',
    modelProvenance: {
      reviewRunId: runId,
      provider: 'provider-a',
      model: 'model-a',
      modelRevision: revision,
    },
  }));
  const runs: FeedbackAlertRun[] = [{ tenantId: tenant, reviewRunId: runId, preset: 'standard' }];
  const signals = findingIds.flatMap((findingId, index) => [
    {
      findingId,
      reviewRunId: runId,
      kind: 'thumbs_up',
      source: 'api',
      actorType: 'user',
      actorId: `user-${index}`,
      occurredAt: previousAt,
      idempotencyKey: `${findingId}-up-${revision}`,
    },
    ...(dropAll || index === 0
      ? [
          {
            findingId,
            reviewRunId: runId,
            kind: 'thumbs_down',
            source: 'api',
            actorType: 'user',
            actorId: 'user-current',
            occurredAt: currentAt,
            idempotencyKey: `${findingId}-down-${revision}`,
          },
        ]
      : []),
  ]);
  return detectFeedbackAcceptanceDrops({
    tenantId: tenant,
    findings,
    signals,
    runs,
    boundaries: [previousAt, currentAt],
    options: { tolerance: 0.2, minimumDecisions: 2 },
  });
}

function authorized(
  findingId: string,
  revision = 'rev-1',
  referenceId = `internal:${findingId}`,
): AuthorizedFeedbackFindingReference {
  return {
    tenantId,
    agentId: 'agent-a',
    preset: 'standard',
    provider: 'provider-a',
    model: 'model-a',
    modelRevision: revision,
    observation: currentAt,
    findingId,
    referenceId,
  };
}

describe('feedback acceptance-drop notification formatter', () => {
  it('formats real detector output and joins only exact authorized references', () => {
    const result = makeDrop(tenantId, 'rev-1', ['f-1', 'f-2', 'f-3']);
    const output = formatFeedbackAcceptanceDropNotification({
      result,
      authorizedReferences: [
        authorized('f-1'),
        authorized('f-2', 'rev-other'),
        { ...authorized('f-3'), tenantId: 'tenant-b' },
        { ...authorized('f-3'), observation: previousAt },
      ],
    });

    expect(result.candidates).toHaveLength(1);
    expect(output).toContain('accepted 3, rejected 0, undetermined 0, total 3');
    expect(output).toContain('accepted 2, rejected 1, undetermined 0, total 3');
    expect(output).toContain('Precision change: -33.33 percentage points.');
    expect(output).toContain('"internal:f-1"');
    expect(output).not.toContain('unavailable');
  });

  it('keeps repeated finding IDs distinct across revision-scoped detector results', () => {
    const first = makeDrop(tenantId, 'rev-1', ['shared', 'a', 'b']);
    const second = makeDrop(tenantId, 'rev-2', ['shared', 'c', 'd']);
    const output = formatFeedbackAcceptanceDropNotification({
      result: {
        tenantId,
        previousAsOf: previousAt,
        currentAsOf: currentAt,
        candidates: [...first.candidates, ...second.candidates],
      },
      authorizedReferences: [
        authorized('shared', 'rev-1', 'ref:one'),
        authorized('shared', 'rev-2', 'ref:two'),
      ],
    });
    expect(output.match(/"ref:one"/g)).toHaveLength(1);
    expect(output.match(/"ref:two"/g)).toHaveLength(1);
    expect(output).not.toContain('unavailable');
  });

  it('marks ambiguous references unavailable and handles empty detector results', () => {
    const result = makeDrop(tenantId, 'rev-1', ['f-1', 'f-2', 'f-3']);
    const output = formatFeedbackAcceptanceDropNotification({
      result,
      authorizedReferences: [authorized('f-1', 'rev-1', 'one'), authorized('f-1', 'rev-1', 'two')],
    });
    expect(output).toContain(
      'Affected finding references: unavailable; unavailable for finding IDs "f-1".',
    );
    expect(
      formatFeedbackAcceptanceDropNotification({
        result: { tenantId, previousAsOf: previousAt, currentAsOf: currentAt, candidates: [] },
        authorizedReferences: [],
      }),
    ).toBe('');
  });

  it('rejects URL shaped reference IDs and caps candidate count', () => {
    const result = makeDrop(tenantId, 'rev-1', ['f-1', 'f-2', 'f-3']);
    expect(() =>
      formatFeedbackAcceptanceDropNotification({
        result,
        authorizedReferences: [authorized('f-1', 'rev-1', 'https://example.test/f-1')],
      }),
    ).toThrow('Invalid authorized finding reference');
    expect(() =>
      formatFeedbackAcceptanceDropNotification({
        result: { ...result, candidates: Array.from({ length: 101 }, () => result.candidates[0]!) },
        authorizedReferences: [],
      }),
    ).toThrow('Invalid feedback alert notification request');
  });

  it('caps a large reference list deterministically and excludes arbitrary URLs and feedback', () => {
    const ids = Array.from(
      { length: 24 },
      (_, index) => `finding-${String(index).padStart(2, '0')}`,
    );
    const result = makeDrop(tenantId, 'rev-1', ids, true);
    const refs = [...ids].reverse().map((id) => authorized(id, 'rev-1', `ref:${id}`));
    const output = formatFeedbackAcceptanceDropNotification({ result, authorizedReferences: refs });
    expect(output).toContain('"ref:finding-00"');
    expect(output).toContain('"ref:finding-19"');
    expect(output).not.toContain('"ref:finding-20"');
    expect(output).toContain('4 more omitted');
    expect(output).not.toContain('https://');
    expect(output).not.toContain('thumbs_up');
    expect(output).toBe(
      formatFeedbackAcceptanceDropNotification({
        result,
        authorizedReferences: [...refs].reverse(),
      }),
    );
  });
});
