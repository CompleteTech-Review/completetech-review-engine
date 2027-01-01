import { describe, expect, it } from 'vitest';
import { assessRaceWatchMixedEvidence } from '../src/racewatch-mixed-evidence.js';
import type { RaceWatchDetectorReport } from '../src/racewatch-detector-pairs.js';
import type { RaceWatchObservation } from '../src/race-watch.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };

const cacheAccesses = [
  { path: 'internal/cache.go', line: 18, column: 4, mode: 'write' as const },
  { path: 'internal/cache.go', line: 37, column: 9, mode: 'read' as const },
] as const;

const queueAccesses = [
  { path: 'internal/queue.go', line: 42, column: 2, mode: 'write' as const },
  { path: 'internal/queue.go', line: 58, column: 7, mode: 'read' as const },
] as const;

const detectorReport = (
  overrides: Partial<RaceWatchDetectorReport> = {},
): RaceWatchDetectorReport => ({
  ...scope,
  tool: 'go-race-detector',
  independentlyAttested: true,
  processSucceeded: true,
  sourceMappings: {
    'build/cache.go': 'internal/cache.go',
    'build/queue.go': 'internal/queue.go',
  },
  findings: [
    {
      fingerprint: 'race-go-pair',
      accesses: [
        { source: 'build/cache.go', line: 37, column: 9, mode: 'read' },
        { source: 'build/cache.go', line: 18, column: 4, mode: 'write' },
      ],
    },
  ],
  ...overrides,
});

const observation = (overrides: Partial<RaceWatchObservation> = {}): RaceWatchObservation => ({
  ...scope,
  tool: 'jcstress',
  tier: 2,
  findingFingerprint: 'race-jcstress',
  verification: 'runtime',
  supportsFinding: true,
  ...overrides,
});

describe('RaceWatch mixed evidence composition', () => {
  it('applies a Go detector match to one finding and a Loom/jcstress observation to another while retaining order and source results', () => {
    const roster = [
      {
        fingerprint: 'race-untouched',
        headSha: scope.headSha,
        evidenceLevel: 'model_inferred' as const,
        title: 'untouched',
      },
      {
        fingerprint: 'race-go-pair',
        headSha: scope.headSha,
        evidenceLevel: 'static_tool' as const,
        accesses: cacheAccesses,
        title: 'go detector match',
      },
      {
        fingerprint: 'race-jcstress',
        headSha: scope.headSha,
        evidenceLevel: 'model_inferred' as const,
        title: 'jcstress runtime match',
      },
    ];

    const result = assessRaceWatchMixedEvidence(
      scope,
      roster,
      { complete: true, reports: [detectorReport()] },
      { complete: true, items: [observation()] },
    );

    expect(result.findings).toEqual([
      {
        ...roster[0],
        evidenceLevel: 'model_inferred',
        detectorPairLevel: null,
        fingerprintLevel: 'model_inferred',
      },
      {
        ...roster[1],
        evidenceLevel: 'test_reproduced',
        detectorPairLevel: 'test_reproduced',
        fingerprintLevel: 'static_tool',
      },
      {
        ...roster[2],
        evidenceLevel: 'runtime_verified',
        detectorPairLevel: null,
        fingerprintLevel: 'runtime_verified',
      },
    ]);
    expect(result.findings.map((finding) => finding.title)).toEqual([
      'untouched',
      'go detector match',
      'jcstress runtime match',
    ]);
    expect(result.complete).toBe(true);
    expect(result.status).toBe('available');
    expect(result.card).toBe('RaceWatch observations available.');
    expect(result.summary).toBe(result.card);
    expect(result.sources).toEqual({
      detectorPairs: {
        complete: true,
        status: 'available',
        card: 'RaceWatch observations available.',
        summary: 'RaceWatch observations available.',
      },
      fingerprintObservations: {
        complete: true,
        status: 'available',
        card: 'RaceWatch observations available.',
        summary: 'RaceWatch observations available.',
      },
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.findings)).toBe(true);
    expect(Object.isFrozen(result.sources)).toBe(true);
  });

  it('handles overlapping corroboration without downgrading baseline or stronger source evidence', () => {
    const roster = [
      {
        fingerprint: 'race-go-pair',
        headSha: scope.headSha,
        evidenceLevel: 'static_tool' as const,
        accesses: cacheAccesses,
      },
      {
        fingerprint: 'race-already-runtime',
        headSha: scope.headSha,
        evidenceLevel: 'runtime_verified' as const,
        accesses: queueAccesses,
      },
    ];

    const result = assessRaceWatchMixedEvidence(
      scope,
      roster,
      {
        complete: true,
        reports: [
          detectorReport({
            findings: [
              {
                fingerprint: 'race-go-pair',
                accesses: [
                  { source: 'build/cache.go', line: 18, column: 4, mode: 'write' },
                  { source: 'build/cache.go', line: 37, column: 9, mode: 'read' },
                ],
              },
              {
                fingerprint: 'race-already-runtime',
                accesses: [
                  { source: 'build/queue.go', line: 42, column: 2, mode: 'write' },
                  { source: 'build/queue.go', line: 58, column: 7, mode: 'read' },
                ],
              },
            ],
          }),
        ],
      },
      {
        complete: true,
        items: [
          observation({
            tool: 'jcstress',
            findingFingerprint: 'race-go-pair',
            verification: 'runtime',
            supportsFinding: true,
          }),
          observation({
            tool: 'loom',
            findingFingerprint: 'race-already-runtime',
            verification: 'test',
            supportsFinding: true,
          }),
        ],
      },
    );

    expect(result.findings).toEqual([
      {
        ...roster[0],
        evidenceLevel: 'runtime_verified',
        detectorPairLevel: 'test_reproduced',
        fingerprintLevel: 'runtime_verified',
      },
      {
        ...roster[1],
        evidenceLevel: 'runtime_verified',
        detectorPairLevel: 'runtime_verified',
        fingerprintLevel: 'runtime_verified',
      },
    ]);
  });

  it('does not promote from unsupported, unattested, or failed evidence', () => {
    const roster = [
      {
        fingerprint: 'race-go-pair',
        headSha: scope.headSha,
        evidenceLevel: 'static_tool' as const,
        accesses: cacheAccesses,
      },
      {
        fingerprint: 'race-loom',
        headSha: scope.headSha,
        evidenceLevel: 'model_inferred' as const,
      },
    ];

    const result = assessRaceWatchMixedEvidence(
      scope,
      roster,
      { complete: true, reports: [detectorReport({ processSucceeded: false })] },
      {
        complete: true,
        items: [
          observation({
            tool: 'loom',
            tier: 1,
            findingFingerprint: 'race-loom',
            verification: 'test',
            supportsFinding: false,
          }),
        ],
      },
    );

    expect(result.findings.map((finding) => finding.evidenceLevel)).toEqual([
      'static_tool',
      'model_inferred',
    ]);
  });

  it('reports empty and unknown source completeness explicitly and preserves supported promotions from complete sources', () => {
    const roster = [
      {
        fingerprint: 'race-go-pair',
        headSha: scope.headSha,
        evidenceLevel: 'static_tool' as const,
        accesses: cacheAccesses,
      },
      {
        fingerprint: 'race-loom',
        headSha: scope.headSha,
        evidenceLevel: 'model_inferred' as const,
      },
    ];

    const empty = assessRaceWatchMixedEvidence(
      scope,
      [],
      { complete: true, reports: [] },
      { complete: true, items: [] },
    );
    expect(empty).toMatchObject({
      findings: [],
      complete: true,
      status: 'none',
      card: 'No RaceWatch observations available.',
      summary: 'No RaceWatch observations available.',
      sources: {
        detectorPairs: {
          complete: true,
          status: 'none',
          card: 'No RaceWatch observations available.',
          summary: 'No RaceWatch observations available.',
        },
        fingerprintObservations: {
          complete: true,
          status: 'none',
          card: 'No RaceWatch observations available.',
          summary: 'No RaceWatch observations available.',
        },
      },
    });

    const partialDetectorIncomplete = assessRaceWatchMixedEvidence(
      scope,
      roster,
      { complete: false, reports: [detectorReport()] },
      {
        complete: true,
        items: [
          observation({
            tool: 'loom',
            tier: 1,
            findingFingerprint: 'race-loom',
            verification: 'test',
            supportsFinding: true,
          }),
        ],
      },
    );
    expect(partialDetectorIncomplete.findings[0]).toMatchObject({
      evidenceLevel: 'static_tool',
      detectorPairLevel: 'static_tool',
      fingerprintLevel: 'static_tool',
    });
    expect(partialDetectorIncomplete.findings[1]).toMatchObject({
      evidenceLevel: 'test_reproduced',
      detectorPairLevel: null,
      fingerprintLevel: 'test_reproduced',
    });
    expect(partialDetectorIncomplete.complete).toBe(false);
    expect(partialDetectorIncomplete.status).toBe('unknown');
    expect(partialDetectorIncomplete.card).toBe(
      'RaceWatch observation availability is unknown for at least one source; available observations were applied.',
    );
    expect(partialDetectorIncomplete.summary).toBe(partialDetectorIncomplete.card);
    expect(partialDetectorIncomplete.sources.detectorPairs).toEqual({
      complete: false,
      status: 'unknown',
      card: 'RaceWatch observation availability is unknown.',
      summary: 'RaceWatch observation availability is unknown.',
    });
    expect(partialDetectorIncomplete.sources.fingerprintObservations).toEqual({
      complete: true,
      status: 'available',
      card: 'RaceWatch observations available.',
      summary: 'RaceWatch observations available.',
    });

    const bothUnknown = assessRaceWatchMixedEvidence(
      scope,
      roster,
      { complete: false, reports: [] },
      { complete: false, items: [] },
    );
    expect(bothUnknown.complete).toBe(false);
    expect(bothUnknown.status).toBe('unknown');
    expect(bothUnknown.card).toBe('RaceWatch observation availability is unknown.');
    expect(bothUnknown.summary).toBe(bothUnknown.card);

    const oneUnknownOneEmpty = assessRaceWatchMixedEvidence(
      scope,
      roster,
      { complete: true, reports: [] },
      { complete: false, items: [] },
    );
    expect(oneUnknownOneEmpty.complete).toBe(false);
    expect(oneUnknownOneEmpty.status).toBe('unknown');
    expect(oneUnknownOneEmpty.card).toBe('RaceWatch observation availability is unknown.');
    expect(oneUnknownOneEmpty.sources.detectorPairs.status).toBe('none');
    expect(oneUnknownOneEmpty.sources.fingerprintObservations.status).toBe('unknown');
  });

  it('rejects mismatched heads, wrong scope provenance, and duplicate fingerprints', () => {
    const validFinding = {
      fingerprint: 'race-go-pair',
      headSha: scope.headSha,
      evidenceLevel: 'static_tool' as const,
      accesses: cacheAccesses,
    };

    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        [validFinding, { ...validFinding, fingerprint: 'other', headSha: 'b'.repeat(40) }],
        { complete: true, reports: [] },
        { complete: true, items: [] },
      ),
    ).toThrow();

    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        [validFinding],
        { complete: true, reports: [detectorReport({ headSha: 'b'.repeat(40) })] },
        { complete: true, items: [] },
      ),
    ).toThrow();

    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        [validFinding],
        { complete: true, reports: [] },
        { complete: true, items: [observation({ repositoryId: 99 })] },
      ),
    ).toThrow();

    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        [validFinding, validFinding],
        { complete: true, reports: [] },
        { complete: true, items: [] },
      ),
    ).toThrow();
  });

  it('enforces existing bounds on findings, reports, and comparison counts', () => {
    const manyFindings = Array.from({ length: 2_001 }, (_, index) => ({
      fingerprint: `race-${index}`,
      headSha: scope.headSha,
      evidenceLevel: 'model_inferred' as const,
    }));
    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        manyFindings,
        { complete: true, reports: [] },
        { complete: true, items: [] },
      ),
    ).toThrow();

    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        [],
        {
          complete: true,
          reports: Array.from({ length: 101 }, () => detectorReport()),
        },
        { complete: true, items: [] },
      ),
    ).toThrow();

    const pairFindings = Array.from({ length: 201 }, (_, index) => ({
      fingerprint: `race-${index}`,
      headSha: scope.headSha,
      evidenceLevel: 'model_inferred' as const,
      accesses: cacheAccesses,
    }));
    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        pairFindings,
        {
          complete: true,
          reports: Array.from({ length: 100 }, () => detectorReport()),
        },
        { complete: true, items: [] },
      ),
    ).toThrow();

    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        Array.from({ length: 101 }, (_, index) => ({
          fingerprint: `race-${index}`,
          headSha: scope.headSha,
          evidenceLevel: 'model_inferred' as const,
        })),
        { complete: true, reports: [] },
        {
          complete: true,
          items: Array.from({ length: 200 }, () => observation()),
        },
      ),
    ).toThrow();

    expect(() =>
      assessRaceWatchMixedEvidence(
        scope,
        [
          {
            fingerprint: 'invalid-accesses',
            headSha: scope.headSha,
            evidenceLevel: 'model_inferred' as const,
            accesses: null as unknown as typeof cacheAccesses,
          },
        ],
        { complete: true, reports: [] },
        { complete: true, items: [] },
      ),
    ).toThrow();
  });
});
