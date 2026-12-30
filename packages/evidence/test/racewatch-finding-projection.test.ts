import { describe, expect, it } from 'vitest';
import { assessRaceWatchFindings } from '../src/racewatch-finding-projection.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const findings = [
  {
    fingerprint: 'race-1',
    headSha: scope.headSha,
    evidenceLevel: 'static_tool' as const,
    title: 'first',
  },
  {
    fingerprint: 'race-2',
    headSha: scope.headSha,
    evidenceLevel: 'model_inferred' as const,
    title: 'second',
  },
];
const observations = [
  {
    ...scope,
    tool: 'go-race-detector' as const,
    tier: 1 as const,
    findingFingerprint: 'race-1',
    verification: 'test' as const,
    supportsFinding: true,
  },
  {
    ...scope,
    tool: 'jcstress' as const,
    tier: 2 as const,
    findingFingerprint: 'race-2',
    verification: 'runtime' as const,
    supportsFinding: true,
  },
];

describe('RaceWatch finding collection projection', () => {
  it('assesses each finding against its matching verified observation and retains order and fields', () => {
    const result = assessRaceWatchFindings(scope, findings, {
      complete: true,
      items: observations,
    });
    expect(result.findings).toEqual([
      { ...findings[0], evidenceLevel: 'test_reproduced' },
      { ...findings[1], evidenceLevel: 'runtime_verified' },
    ]);
    expect(result.findings.map((finding) => finding.title)).toEqual(['first', 'second']);
    expect(result.card).toBe('RaceWatch observations available.');
    expect(result.summary).toBe(result.card);
  });

  it('does not promote a non-supporting observation or lower stronger existing evidence', () => {
    const result = assessRaceWatchFindings(
      scope,
      [findings[0]!, { ...findings[1]!, evidenceLevel: 'runtime_verified' as const }],
      { complete: true, items: [{ ...observations[0]!, supportsFinding: false }] },
    );
    expect(result.findings.map((finding) => finding.evidenceLevel)).toEqual([
      'static_tool',
      'runtime_verified',
    ]);
  });

  it('keeps a stale or incomplete report from promoting and reports unknown availability consistently', () => {
    const stale = { ...observations[0]!, headSha: 'b'.repeat(40) };
    expect(() =>
      assessRaceWatchFindings(scope, findings, { complete: true, items: [stale] }),
    ).toThrow();
    const incomplete = assessRaceWatchFindings(scope, findings, {
      complete: false,
      items: [observations[0]!],
    });
    expect(incomplete.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(incomplete.card).toBe('RaceWatch observation availability is unknown.');
    expect(incomplete.summary).toBe(incomplete.card);
  });

  it('reports confirmed absence even when the collection has no findings', () => {
    expect(assessRaceWatchFindings(scope, [], { complete: true, items: [] })).toEqual({
      findings: [],
      card: 'No RaceWatch observations available.',
      summary: 'No RaceWatch observations available.',
    });
  });

  it('rejects duplicate fingerprints, mixed heads, and excessive comparison work', () => {
    expect(() =>
      assessRaceWatchFindings(scope, [findings[0]!, findings[0]!], {
        complete: true,
        items: [],
      }),
    ).toThrow();
    expect(() =>
      assessRaceWatchFindings(scope, [findings[0]!, { ...findings[1]!, headSha: 'b'.repeat(40) }], {
        complete: true,
        items: [],
      }),
    ).toThrow();
    expect(() =>
      assessRaceWatchFindings(
        scope,
        Array.from({ length: 101 }, (_, index) => ({
          fingerprint: `race-${index}`,
          headSha: scope.headSha,
          evidenceLevel: 'model_inferred' as const,
        })),
        { complete: true, items: Array.from({ length: 200 }, () => observations[0]!) },
      ),
    ).toThrow();
  });
});
