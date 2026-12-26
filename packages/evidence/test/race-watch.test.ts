import { describe, expect, it } from 'vitest';
import { assessRaceWatchEvidence } from '../src/race-watch.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { fingerprint: 'race-1', evidenceLevel: 'static_tool' as const };
const item = {
  ...scope,
  tool: 'go-race-detector' as const,
  tier: 1 as const,
  findingFingerprint: 'race-1',
  verification: 'test' as const,
};

describe('RaceWatch CI assessment', () => {
  it('raises only for matching verified evidence, preserving the strongest level', () => {
    expect(
      assessRaceWatchEvidence(scope, finding, { complete: true, items: [item] }).evidenceLevel,
    ).toBe('test_reproduced');
    expect(
      assessRaceWatchEvidence(scope, finding, {
        complete: true,
        items: [{ ...item, verification: 'runtime' }],
      }).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessRaceWatchEvidence(
        scope,
        { ...finding, evidenceLevel: 'runtime_verified' },
        { complete: true, items: [item] },
      ).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessRaceWatchEvidence(scope, finding, {
        complete: true,
        items: [{ ...item, findingFingerprint: 'other' }],
      }).evidenceLevel,
    ).toBe('static_tool');
  });
  it('reports absence only for a complete empty snapshot', () => {
    expect(assessRaceWatchEvidence(scope, finding, { complete: true, items: [] })).toMatchObject({
      card: 'No CI evidence available.',
      summary: 'No CI evidence available.',
    });
    expect(assessRaceWatchEvidence(scope, finding, { complete: false, items: [] })).toMatchObject({
      card: 'CI evidence availability is unknown.',
      summary: 'CI evidence availability is unknown.',
    });
  });
  it('rejects scope mismatches and malformed evidence without modifying input', () => {
    for (const bad of [
      { ...item, headSha: 'b'.repeat(40) },
      { ...item, installationId: 3 },
      { ...item, repositoryId: 3 },
      { ...item, tool: 'unknown' },
      { ...item, tier: 0 },
      { ...item, verification: 'claimed' },
    ]) {
      expect(() =>
        assessRaceWatchEvidence(scope, finding, { complete: true, items: [bad] } as never),
      ).toThrow();
    }
    expect(item).toEqual({
      ...scope,
      tool: 'go-race-detector',
      tier: 1,
      findingFingerprint: 'race-1',
      verification: 'test',
    });
  });
  it('does not promote from an incomplete snapshot', () => {
    expect(
      assessRaceWatchEvidence(scope, finding, { complete: false, items: [item] }).evidenceLevel,
    ).toBe('static_tool');
  });
});
