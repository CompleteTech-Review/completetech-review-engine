import { describe, expect, it } from 'vitest';
import {
  detectFeedbackAcceptanceDrops,
  type FeedbackAlertRequest,
} from '../src/feedback-alerts.js';

const tenantId = 'tenant-input-consistency';
const t1 = '2026-11-03T12:00:00Z';
const t2 = '2026-11-03T13:00:00Z';
const after = '2026-11-03T14:00:00Z';

function plainRequest(): FeedbackAlertRequest {
  const findings = ['f1', 'f2'].map((findingId) => ({
    tenantId,
    findingId,
    reviewRunId: 'run-1',
    agentId: 'agent-1',
    modelProvenance: {
      reviewRunId: 'run-1',
      provider: 'provider-1',
      model: 'model-1',
      modelRevision: 'revision-1',
    },
  }));
  const signal = (findingId: string, kind: string, occurredAt: string) => ({
    findingId,
    reviewRunId: 'run-1',
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'user-1',
    occurredAt,
    idempotencyKey: `${findingId}-${kind}-${occurredAt}`,
  });
  return {
    tenantId,
    findings,
    signals: [
      signal('f1', 'thumbs_up', t1),
      signal('f2', 'thumbs_up', t1),
      signal('f1', 'thumbs_down', t2),
    ],
    runs: [{ tenantId, reviewRunId: 'run-1', preset: 'standard' }],
    boundaries: [t1, t2],
    options: { tolerance: 0.1, minimumDecisions: 2 },
  };
}

describe('feedback alert input consistency', () => {
  it('uses one snapshot for scoring, grouping, attribution, boundaries and options', () => {
    const control = detectFeedbackAcceptanceDrops(plainRequest());
    const request = plainRequest();
    const target = request.findings[0]!;
    let provenanceReads = 0;
    let revisionReads = 0;
    const mutableProvenance = {
      reviewRunId: 'run-1',
      provider: 'provider-1',
      model: 'model-1',
      get modelRevision() {
        revisionReads++;
        return revisionReads === 1 ? 'revision-1' : 'revision-2';
      },
      configurable: true,
    };
    Object.defineProperty(target, 'modelProvenance', {
      enumerable: true,
      get() {
        provenanceReads++;
        return provenanceReads === 1
          ? mutableProvenance
          : {
              reviewRunId: 'run-1',
              provider: 'provider-1',
              model: 'model-1',
              modelRevision: 'revision-2',
            };
      },
    });
    const rejection = request.signals[2] as Record<string, unknown>;
    let timeReads = 0;
    Object.defineProperty(rejection, 'occurredAt', {
      enumerable: true,
      get() {
        timeReads++;
        return timeReads === 1 ? t2 : after;
      },
    });
    let boundaryReads = 0;
    Object.defineProperty(request.boundaries, '0', {
      configurable: true,
      get() {
        boundaryReads++;
        return boundaryReads === 1 ? t1 : after;
      },
    });
    let toleranceReads = 0;
    Object.defineProperties(request.options, {
      tolerance: {
        configurable: true,
        get() {
          toleranceReads++;
          return toleranceReads === 1 ? 0.1 : 1;
        },
      },
    });
    const mutating = request.signals[0] as Record<string, unknown>;
    Object.defineProperty(mutating, 'idempotencyKey', {
      enumerable: true,
      get() {
        // This runs during signal validation. The nested provenance must already
        // have been copied before any signal is inspected.
        Object.defineProperty(mutableProvenance, 'modelRevision', { value: 'revision-3' });
        return 'f1-thumbs-up';
      },
    });

    const result = detectFeedbackAcceptanceDrops(request);
    expect(result).toEqual(control);
    expect(result.candidates[0]?.findingIds).toEqual(['f1']);
    expect(result.candidates[0]?.previous.modelRevision).toBe('revision-1');
    expect(provenanceReads).toBe(1);
    expect(revisionReads).toBe(1);
    expect(timeReads).toBe(1);
    expect(boundaryReads).toBe(1);
    expect(toleranceReads).toBe(1);
  });

  it('preserves empty groups, invalid input, exact tolerance and duplicate handling', () => {
    const empty = detectFeedbackAcceptanceDrops({
      tenantId,
      findings: [],
      signals: [],
      runs: [],
      boundaries: [t1, t2],
      options: { tolerance: 0, minimumDecisions: 1 },
    });
    expect(empty.candidates).toEqual([]);
    expect(empty.previousAsOf).toBe(t1);
    expect(() =>
      detectFeedbackAcceptanceDrops({
        ...plainRequest(),
        boundaries: [t1, t1],
      }),
    ).toThrow();
    expect(() =>
      detectFeedbackAcceptanceDrops({
        ...plainRequest(),
        signals: [{ findingId: 'f1' }],
      }),
    ).toThrow();

    const exactBase = plainRequest();
    const exact = {
      ...exactBase,
      options: { tolerance: 0.5, minimumDecisions: 2 },
      signals: [...exactBase.signals, exactBase.signals[2]],
    };
    expect(detectFeedbackAcceptanceDrops(exact).candidates).toEqual([]);
  });
});
