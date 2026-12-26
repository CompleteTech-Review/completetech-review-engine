import { describe, expect, it } from 'vitest';
import { assessRaceWatchEvidence } from '../src/race-watch.js';
import { normalizeCheckAnnotations } from '../src/check-annotations.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'race-1',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};
const item = {
  ...scope,
  tool: 'go-race-detector' as const,
  tier: 1 as const,
  findingFingerprint: 'race-1',
  verification: 'test' as const,
  supportsFinding: true,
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
      card: 'No RaceWatch observations available.',
      summary: 'No RaceWatch observations available.',
    });
    expect(assessRaceWatchEvidence(scope, finding, { complete: false, items: [] })).toMatchObject({
      card: 'RaceWatch observation availability is unknown.',
      summary: 'RaceWatch observation availability is unknown.',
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
      { ...item, supportsFinding: undefined },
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
      supportsFinding: true,
    });
  });
  it('rejects a retained finding from another head with the same fingerprint', () => {
    expect(() =>
      assessRaceWatchEvidence(
        scope,
        { ...finding, headSha: 'b'.repeat(40) },
        {
          complete: true,
          items: [item],
        },
      ),
    ).toThrow();
  });
  it('does not promote a clean rerun even when it targets the exact finding', () => {
    for (const verification of ['test', 'runtime'] as const) {
      expect(
        assessRaceWatchEvidence(scope, finding, {
          complete: true,
          items: [{ ...item, tool: 'jcstress', verification, supportsFinding: false }],
        }),
      ).toMatchObject({
        evidenceLevel: 'static_tool',
        card: 'RaceWatch observations available.',
        summary: 'RaceWatch observations available.',
      });
    }
  });
  it('does not claim static CI evidence is absent when no RaceWatch observations exist', () => {
    const annotation = normalizeCheckAnnotations(
      [{ path: 'src/race.c', start_line: 1, annotation_level: 'warning', message: 'race' }],
      { toolName: 'thread-sanitizer', toolVersion: '1', tier: 1, appId: 1, checkRunId: 2 },
    );
    expect(annotation.evidence.evidenceLevel).toBe('static_tool');
    expect(annotation.evidence.results).toHaveLength(1);
    expect(assessRaceWatchEvidence(scope, finding, { complete: true, items: [] })).toMatchObject({
      evidenceLevel: 'static_tool',
      card: 'No RaceWatch observations available.',
      summary: 'No RaceWatch observations available.',
    });
  });
  it('does not promote from an incomplete snapshot', () => {
    expect(
      assessRaceWatchEvidence(scope, finding, { complete: false, items: [item] }).evidenceLevel,
    ).toBe('static_tool');
  });
});
