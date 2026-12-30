import { describe, expect, it } from 'vitest';
import type { RaceWatchObservation } from '@ctr/evidence';
import { assessRecordedRaceWatchFinding } from '../src/race-watch-baseline.js';

const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const fingerprint = 'trusted-fingerprint';
const scope = { installationId: 7, repositoryId: 11, headSha };

function recordedFinding(overrides: Record<string, unknown> = {}) {
  return {
    id: 'finding-1',
    fingerprint: 'model-claimed-fingerprint',
    agentId: 'race-watch',
    title: 'Concurrent updates can overwrite state',
    body: 'Two workers can read the same value and publish conflicting updates.',
    severity: 'high',
    evidenceLevel: 'model_inferred',
    confidence: 0.8,
    file: 'src/state.ts',
    status: 'open',
    headSha,
    findingType: 'race-condition',
    concurrencyEvidence: 'Workers A and B can interleave between read and write.',
    ...overrides,
  };
}

function observation(overrides: Partial<RaceWatchObservation> = {}): RaceWatchObservation {
  return {
    ...scope,
    tool: 'go-race-detector',
    tier: 1,
    findingFingerprint: fingerprint,
    verification: 'test',
    supportsFinding: true,
    ...overrides,
  };
}

describe('assessRecordedRaceWatchFinding', () => {
  it('binds model output to trusted identity and reports absent observations without implying execution', () => {
    const result = assessRecordedRaceWatchFinding(
      recordedFinding(),
      { headSha, fingerprint },
      scope,
      { complete: true, items: [] },
    );

    expect(result.finding).toMatchObject({ fingerprint, headSha, evidenceLevel: 'model_inferred' });
    expect(result.assessment).toEqual({
      evidenceLevel: 'model_inferred',
      card: 'No RaceWatch observations available.',
      summary: 'No RaceWatch observations available.',
    });
  });

  it('keeps an incomplete inventory unknown and does not promote', () => {
    const result = assessRecordedRaceWatchFinding(
      recordedFinding(),
      { headSha, fingerprint },
      scope,
      { complete: false, items: [observation()] },
    );
    expect(result.finding.evidenceLevel).toBe('model_inferred');
    expect(result.assessment).toMatchObject({
      evidenceLevel: 'model_inferred',
      card: 'RaceWatch observation availability is unknown.',
    });
  });

  it('rejects a missing observation snapshot instead of inferring that no detector ran', () => {
    expect(() =>
      assessRecordedRaceWatchFinding(
        recordedFinding(),
        { headSha, fingerprint },
        scope,
        undefined as never,
      ),
    ).toThrow();
  });

  it('does not promote for unrelated observations', () => {
    const result = assessRecordedRaceWatchFinding(
      recordedFinding(),
      { headSha, fingerprint },
      scope,
      { complete: true, items: [observation({ findingFingerprint: 'another-finding' })] },
    );
    expect(result.finding.evidenceLevel).toBe('model_inferred');
    expect(result.assessment.evidenceLevel).toBe('model_inferred');
  });

  it('returns a verified upgrade separately from the normalized model finding', () => {
    const result = assessRecordedRaceWatchFinding(
      recordedFinding(),
      { headSha, fingerprint },
      scope,
      { complete: true, items: [observation()] },
    );
    expect(result.finding).toMatchObject({ fingerprint, evidenceLevel: 'model_inferred' });
    expect(result.assessment).toMatchObject({
      evidenceLevel: 'test_reproduced',
      card: 'RaceWatch observations available.',
      summary: 'RaceWatch observations available.',
    });
  });

  it('rejects a finding from a different reviewed head', () => {
    expect(() =>
      assessRecordedRaceWatchFinding(
        recordedFinding({ headSha: otherHeadSha }),
        { headSha, fingerprint },
        scope,
        { complete: true, items: [] },
      ),
    ).toThrow(/head/i);
  });

  it('rejects self-asserted elevated evidence', () => {
    expect(() =>
      assessRecordedRaceWatchFinding(
        recordedFinding({ evidenceLevel: 'runtime_verified' }),
        { headSha, fingerprint },
        scope,
        { complete: true, items: [] },
      ),
    ).toThrow();
  });
});
