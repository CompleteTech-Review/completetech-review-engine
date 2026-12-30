import { describe, expect, it } from 'vitest';
import { assessRaceWatchFindings } from '../src/racewatch-detector-pairs.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const accesses = [
  { path: 'internal/cache.go', line: 18, column: 4, mode: 'write' as const },
  { path: 'internal/cache.go', line: 37, column: 9, mode: 'read' as const },
] as const;
const findings = [
  {
    fingerprint: 'trusted-race-a',
    headSha: scope.headSha,
    evidenceLevel: 'static_tool' as const,
    accesses,
  },
  {
    fingerprint: 'trusted-race-b',
    headSha: scope.headSha,
    evidenceLevel: 'model_inferred' as const,
    accesses: [accesses[0], { ...accesses[1], path: 'internal/other.go' }] as const,
  },
];
const report = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  tool: 'go-race-detector' as const,
  independentlyAttested: true,
  processSucceeded: true,
  sourceMappings: { 'build/cache.go': 'internal/cache.go' },
  findings: [
    {
      fingerprint: 'trusted-race-a',
      accesses: [
        { source: 'build/cache.go', line: 37, column: 9, mode: 'read' as const },
        { source: 'build/cache.go', line: 18, column: 4, mode: 'write' as const },
      ] as const,
    },
  ],
  ...overrides,
});

describe('RaceWatch detector access pairs', () => {
  it('matches both access sites and modes independent of detector order', () => {
    const result = assessRaceWatchFindings(scope, findings, {
      complete: true,
      reports: [report()],
    });
    expect(result.findings.map((item) => item.evidenceLevel)).toEqual([
      'test_reproduced',
      'model_inferred',
    ]);
  });

  it('accepts repeated reports for one pair and a matching pair among unrelated findings', () => {
    const unrelated = report({
      findings: [
        {
          fingerprint: 'unrelated',
          accesses: [
            { source: 'build/cache.go', line: 1, column: 1, mode: 'read' },
            { source: 'build/cache.go', line: 2, column: 1, mode: 'write' },
          ],
        },
      ],
    });
    const result = assessRaceWatchFindings(scope, findings, {
      complete: true,
      reports: [unrelated, report(), report({ tool: 'thread-sanitizer' })],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.findings[1]?.evidenceLevel).toBe('model_inferred');
  });

  it('does not match one site, a different operation, or incomplete source mapping', () => {
    const oneSite = report({
      findings: [
        {
          fingerprint: 'trusted-race-a',
          accesses: [
            { source: 'build/cache.go', line: 18, column: 4, mode: 'write' },
            { source: 'build/cache.go', line: 99, column: 1, mode: 'read' },
          ],
        },
      ],
    });
    const wrongMode = report({
      findings: [
        {
          fingerprint: 'trusted-race-a',
          accesses: [
            { source: 'build/cache.go', line: 18, column: 4, mode: 'read' },
            { source: 'build/cache.go', line: 37, column: 9, mode: 'read' },
          ],
        },
      ],
    });
    const incomplete = report({ sourceMappings: {} });
    for (const candidate of [oneSite, wrongMode, incomplete]) {
      expect(
        assessRaceWatchFindings(scope, findings, { complete: true, reports: [candidate] })
          .findings[0]?.evidenceLevel,
      ).toBe('static_tool');
    }
  });

  it('requires an independently attested successful execution', () => {
    for (const candidate of [
      report({ independentlyAttested: false }),
      report({ processSucceeded: false }),
    ]) {
      expect(
        assessRaceWatchFindings(scope, findings, { complete: true, reports: [candidate] })
          .findings[0]?.evidenceLevel,
      ).toBe('static_tool');
    }
  });

  it('rejects stale heads and wrong repositories', () => {
    expect(() =>
      assessRaceWatchFindings(scope, findings, {
        complete: true,
        reports: [report({ headSha: 'b'.repeat(40) })],
      }),
    ).toThrow();
    expect(() =>
      assessRaceWatchFindings(scope, findings, {
        complete: true,
        reports: [report({ repositoryId: 23 })],
      }),
    ).toThrow();
  });

  it('keeps empty and incomplete evidence messages on both card and summary', () => {
    expect(assessRaceWatchFindings(scope, [], { complete: true, reports: [] })).toMatchObject({
      card: 'No RaceWatch observations available.',
      summary: 'No RaceWatch observations available.',
    });
    expect(
      assessRaceWatchFindings(scope, findings, { complete: false, reports: [report()] }),
    ).toMatchObject({
      card: 'RaceWatch observation availability is unknown.',
      summary: 'RaceWatch observation availability is unknown.',
    });
  });
});
