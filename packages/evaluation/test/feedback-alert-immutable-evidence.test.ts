import { describe, expect, it } from 'vitest';
import {
  detectFeedbackAcceptanceDrops,
  type FeedbackAlertFinding,
  type FeedbackAlertRun,
} from '../src/feedback-alerts.js';

const tenantId = 'tenant-immutable-evidence';
const previousAt = '2026-11-03T12:00:00Z';
const currentAt = '2026-11-03T13:00:00Z';

function finding(findingId: string, reviewRunId: string, modelRevision: string) {
  const value: FeedbackAlertFinding = {
    tenantId,
    findingId,
    reviewRunId,
    agentId: 'dataguard',
    modelProvenance: {
      reviewRunId,
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      modelRevision,
    },
  };
  return value;
}

function run(reviewRunId: string): FeedbackAlertRun {
  return { tenantId, reviewRunId, preset: 'standard' };
}

function signal(findingId: string, reviewRunId: string, kind: string, occurredAt: string) {
  return {
    findingId,
    reviewRunId,
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'github:42',
    occurredAt,
    idempotencyKey: `${findingId}-${kind}-${occurredAt}`,
  };
}

describe('feedback alert immutable evidence', () => {
  it('returns detached immutable candidates for consecutive observations and model revisions', () => {
    const runs = [run('run-rev-1'), run('run-rev-2')];
    const findings = [
      finding('rev1-a', 'run-rev-1', 'rev-1'),
      finding('rev1-b', 'run-rev-1', 'rev-1'),
      finding('rev1-c', 'run-rev-1', 'rev-1'),
      finding('rev2-a', 'run-rev-2', 'rev-2'),
      finding('rev2-b', 'run-rev-2', 'rev-2'),
    ];
    const signals = [
      signal('rev1-a', 'run-rev-1', 'thumbs_up', previousAt),
      signal('rev1-b', 'run-rev-1', 'thumbs_up', previousAt),
      signal('rev1-c', 'run-rev-1', 'thumbs_up', previousAt),
      signal('rev1-a', 'run-rev-1', 'thumbs_down', currentAt),
      signal('rev2-a', 'run-rev-2', 'thumbs_up', previousAt),
      signal('rev2-b', 'run-rev-2', 'thumbs_up', previousAt),
    ];
    const boundaries: [string, string] = [previousAt, currentAt];

    const result = detectFeedbackAcceptanceDrops({
      tenantId,
      findings,
      signals,
      runs,
      boundaries,
      options: { tolerance: 0.2, minimumDecisions: 2 },
    });

    expect(result.candidates).toHaveLength(1);
    const candidate = result.candidates[0]!;
    expect(candidate).toMatchObject({
      previous: { modelRevision: 'rev-1', preset: 'standard', precision: 1, asOf: previousAt },
      current: {
        modelRevision: 'rev-1',
        preset: 'standard',
        precision: 2 / 3,
        asOf: currentAt,
      },
      findingIds: ['rev1-a'],
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.candidates)).toBe(true);
    expect(Object.isFrozen(candidate)).toBe(true);
    expect(Object.isFrozen(candidate.previous)).toBe(true);
    expect(Object.isFrozen(candidate.current)).toBe(true);
    expect(Object.isFrozen(candidate.findingIds)).toBe(true);
    expect(() => {
      (candidate.findingIds as string[])[0] = 'rev2-a';
    }).toThrow(TypeError);
    expect(() => (candidate.findingIds as string[]).push('rev1-b')).toThrow(TypeError);
    expect(() => {
      (candidate as { findingIds: readonly string[] }).findingIds = ['rev2-a'];
    }).toThrow(TypeError);
    expect(() => {
      (candidate.previous as { model: string | null }).model = 'changed-model';
    }).toThrow(TypeError);
    expect(() => {
      (candidate.previous as { preset: string | null }).preset = 'changed-preset';
    }).toThrow(TypeError);
    expect(() => {
      (candidate.current as { precision: number | null }).precision = 1;
    }).toThrow(TypeError);

    expect(candidate.previous.model).toBe('claude-sonnet-4');
    expect(candidate.previous.preset).toBe('standard');
    expect(candidate.current.precision).toBe(2 / 3);
    expect(candidate.findingIds).toEqual(['rev1-a']);

    expect(Object.isFrozen(findings)).toBe(false);
    expect(Object.isFrozen(findings[0])).toBe(false);
    expect(Object.isFrozen(findings[0]!.modelProvenance)).toBe(false);
    expect(Object.isFrozen(signals)).toBe(false);
    expect(Object.isFrozen(signals[0])).toBe(false);
    expect(Object.isFrozen(runs)).toBe(false);
    expect(Object.isFrozen(runs[0])).toBe(false);
    expect(Object.isFrozen(boundaries)).toBe(false);

    findings.push(finding('later', 'run-rev-1', 'rev-1'));
    signals.push(signal('rev1-b', 'run-rev-1', 'thumbs_down', currentAt));
    (runs[0] as { preset: string | null }).preset = 'changed-preset';
    boundaries[0] = currentAt;
    expect(candidate.previous.preset).toBe('standard');
    expect(candidate.findingIds).toEqual(['rev1-a']);
    expect(result.previousAsOf).toBe(previousAt);
  });
});
