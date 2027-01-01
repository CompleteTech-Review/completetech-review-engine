import { describe, expect, it } from 'vitest';
import {
  assessRaceWatchFindings,
  type RaceWatchAccessMode,
  type RaceWatchDetectorReport,
  type RaceWatchMappedAccess,
  type RaceWatchPairFinding,
} from '../src/racewatch-detector-pairs.js';
import type { RaceWatchLevel } from '../src/race-watch.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const modes: readonly RaceWatchAccessMode[] = ['read', 'write', 'atomic-read', 'atomic-write'];
const levels: readonly RaceWatchLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];

function makeAccess(
  path: string,
  line: number,
  column: number,
  mode: RaceWatchAccessMode,
): RaceWatchMappedAccess {
  return { path, line, column, mode };
}

function makeFinding(
  index: number,
  overrides: Partial<RaceWatchPairFinding> = {},
): RaceWatchPairFinding {
  return {
    fingerprint: `trusted-race-${index}`,
    headSha: scope.headSha,
    evidenceLevel: levels[index % levels.length]!,
    accesses: [
      makeAccess(`internal/pkg-${index}.go`, 10 + index, 4, 'write'),
      makeAccess(`internal/pkg-${index}.go`, 40 + index, 9, 'read'),
    ],
    ...overrides,
  };
}

function makeReport(
  findings: RaceWatchDetectorReport['findings'],
  sourceMappings: Record<string, string>,
  overrides: Partial<RaceWatchDetectorReport> = {},
): RaceWatchDetectorReport {
  return {
    ...scope,
    tool: 'go-race-detector',
    independentlyAttested: true,
    processSucceeded: true,
    sourceMappings,
    findings,
    ...overrides,
  };
}

function referenceSiteKey(site: RaceWatchMappedAccess): string {
  return JSON.stringify([site.path, site.line, site.column, site.mode]);
}

function referencePairKey(sites: readonly [RaceWatchMappedAccess, RaceWatchMappedAccess]): string {
  return [referenceSiteKey(sites[0]), referenceSiteKey(sites[1])].sort().join('|');
}

/** Simple linear reference matcher used to verify parity with the indexed implementation. */
function referenceAssess(
  targetScope: typeof scope,
  targetFindings: readonly RaceWatchPairFinding[],
  snapshot: { readonly complete: boolean; readonly reports: readonly RaceWatchDetectorReport[] },
) {
  const reproduced = new Set<string>();
  let observed = false;

  for (const report of snapshot.reports) {
    if (report.findings.length > 0) observed = true;
    if (!snapshot.complete || !report.independentlyAttested || !report.processSucceeded) continue;
    for (const reported of report.findings) {
      const a0 = reported.accesses[0];
      const a1 = reported.accesses[1];
      const p0 = report.sourceMappings[a0.source];
      const p1 = report.sourceMappings[a1.source];
      if (!p0 || !p1) continue;
      const mappedPair: readonly [RaceWatchMappedAccess, RaceWatchMappedAccess] = [
        { path: p0, line: a0.line, column: a0.column, mode: a0.mode },
        { path: p1, line: a1.line, column: a1.column, mode: a1.mode },
      ];
      const match = targetFindings.find((f) => f.fingerprint === reported.fingerprint);
      if (match && referencePairKey(match.accesses) === referencePairKey(mappedPair)) {
        reproduced.add(match.fingerprint);
      }
    }
  }

  const message = !snapshot.complete
    ? 'RaceWatch observation availability is unknown.'
    : !observed
      ? 'No RaceWatch observations available.'
      : 'RaceWatch observations available.';

  return {
    findings: targetFindings.map((finding) => {
      const prior = levels.indexOf(finding.evidenceLevel);
      const next = reproduced.has(finding.fingerprint) ? Math.max(prior, 2) : prior;
      return { ...finding, evidenceLevel: levels[next]! };
    }),
    card: message,
    summary: message,
  };
}

describe('RaceWatch detector attribution index', () => {
  it('bounds lookup work independent of report density without wall-clock assertions', () => {
    const findingCount = 120;
    const rawFindings = Array.from({ length: findingCount }, (_, index) =>
      makeFinding(index, index === findingCount - 1 ? { evidenceLevel: 'static_tool' } : {}),
    );
    const sourceMappings: Record<string, string> = { 'build/noise.go': 'internal/noise.go' };
    for (let index = 0; index < findingCount; index += 1) {
      sourceMappings[`build/pkg-${index}.go`] = `internal/pkg-${index}.go`;
    }

    const measureReads = (reportCount: number, unrelatedPerReport: number) => {
      let findCalls = 0;
      let indexReads = 0;
      let fingerprintReads = 0;

      const instrumentedFindings = rawFindings.map((finding) => ({
        ...finding,
        get fingerprint() {
          fingerprintReads += 1;
          return finding.fingerprint;
        },
      }));

      const proxy = new Proxy(instrumentedFindings, {
        get(target, prop, receiver) {
          if (prop === 'find') {
            findCalls += 1;
          } else if (typeof prop === 'string' && /^(?:0|[1-9][0-9]*)$/.test(prop)) {
            indexReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const reports: RaceWatchDetectorReport[] = [];
      for (let r = 0; r < reportCount; r += 1) {
        const reportedFindings: RaceWatchDetectorReport['findings'][number][] = [];
        for (let u = 0; u < unrelatedPerReport; u += 1) {
          reportedFindings.push({
            fingerprint: `unrelated-${r}-${u}`,
            accesses: [
              { source: 'build/noise.go', line: 1 + u, column: 1, mode: 'read' },
              { source: 'build/noise.go', line: 2 + u, column: 2, mode: 'write' },
            ],
          });
        }
        const target = rawFindings[findingCount - 1]!;
        reportedFindings.push({
          fingerprint: target.fingerprint,
          accesses: [
            {
              source: `build/pkg-${findingCount - 1}.go`,
              line: target.accesses[1].line,
              column: target.accesses[1].column,
              mode: target.accesses[1].mode,
            },
            {
              source: `build/pkg-${findingCount - 1}.go`,
              line: target.accesses[0].line,
              column: target.accesses[0].column,
              mode: target.accesses[0].mode,
            },
          ],
        });
        reports.push(
          makeReport(reportedFindings, sourceMappings, {
            tool: r % 2 === 0 ? 'go-race-detector' : 'thread-sanitizer',
          }),
        );
      }

      const result = assessRaceWatchFindings(scope, proxy, { complete: true, reports });
      return { result, findCalls, indexReads, fingerprintReads };
    };

    const sparse = measureReads(1, 0);
    const dense = measureReads(20, 400);

    expect(dense.findCalls).toBe(0);
    expect(dense.indexReads).toBe(sparse.indexReads);
    expect(dense.indexReads).toBeLessThanOrEqual(findingCount * 2);
    expect(dense.fingerprintReads).toBe(sparse.fingerprintReads);
    expect(dense.result.findings[findingCount - 1]?.evidenceLevel).toBe('test_reproduced');
  });

  it('handles dense reports with matches at the end and repeated reversed pairs while preserving order and ranking', () => {
    const rawFindings = Array.from({ length: 60 }, (_, index) => makeFinding(index));
    const sourceMappings: Record<string, string> = {
      'build/unrelated.go': 'internal/unrelated.go',
    };
    const matchedIndices = [0, 17, 33, 58, 59];
    for (const index of matchedIndices) {
      sourceMappings[`build/pkg-${index}.go`] = `internal/pkg-${index}.go`;
    }

    const noise: RaceWatchDetectorReport['findings'][number][] = Array.from(
      { length: 300 },
      (_, index) => ({
        fingerprint: `noise-${index}`,
        accesses: [
          { source: 'build/unrelated.go', line: 100 + index, column: 3, mode: 'read' },
          { source: 'build/unrelated.go', line: 200 + index, column: 7, mode: 'write' },
        ],
      }),
    );

    const trailingMatches: RaceWatchDetectorReport['findings'][number][] = matchedIndices.map(
      (index) => {
        const target = rawFindings[index]!;
        return {
          fingerprint: target.fingerprint,
          accesses: [
            {
              source: `build/pkg-${index}.go`,
              line: target.accesses[1].line,
              column: target.accesses[1].column,
              mode: target.accesses[1].mode,
            },
            {
              source: `build/pkg-${index}.go`,
              line: target.accesses[0].line,
              column: target.accesses[0].column,
              mode: target.accesses[0].mode,
            },
          ],
        };
      },
    );

    const reports = [
      makeReport([...noise, ...trailingMatches], sourceMappings, { tool: 'go-race-detector' }),
      makeReport([...trailingMatches, ...noise], sourceMappings, { tool: 'thread-sanitizer' }),
    ];

    const result = assessRaceWatchFindings(scope, rawFindings, { complete: true, reports });

    expect(result.findings.map((finding) => finding.fingerprint)).toEqual(
      rawFindings.map((finding) => finding.fingerprint),
    );
    expect(result.card).toBe('RaceWatch observations available.');
    expect(result.summary).toBe('RaceWatch observations available.');

    const matchedSet = new Set(matchedIndices.map((index) => `trusted-race-${index}`));
    for (const [index, projected] of result.findings.entries()) {
      const original = rawFindings[index]!;
      const expectedLevel = matchedSet.has(original.fingerprint)
        ? levels[Math.max(levels.indexOf(original.evidenceLevel), 2)]
        : original.evidenceLevel;
      expect(projected.evidenceLevel).toBe(expectedLevel);
      expect(Object.isFrozen(projected)).toBe(true);
    }
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.findings)).toBe(true);
  });

  it('rejects mode differences and one-column mismatches on either access site', () => {
    const base = makeFinding(0, {
      evidenceLevel: 'static_tool',
      accesses: [
        makeAccess('internal/shared.go', 12, 5, 'write'),
        makeAccess('internal/shared.go', 28, 9, 'read'),
      ],
    });
    const mapping = { 'src/shared.go': 'internal/shared.go' };

    for (const mode of modes) {
      if (mode !== 'write') {
        const result = assessRaceWatchFindings(scope, [base], {
          complete: true,
          reports: [
            makeReport(
              [
                {
                  fingerprint: base.fingerprint,
                  accesses: [
                    { source: 'src/shared.go', line: 12, column: 5, mode },
                    { source: 'src/shared.go', line: 28, column: 9, mode: 'read' },
                  ],
                },
              ],
              mapping,
            ),
          ],
        });
        expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
      }
      if (mode !== 'read') {
        const result = assessRaceWatchFindings(scope, [base], {
          complete: true,
          reports: [
            makeReport(
              [
                {
                  fingerprint: base.fingerprint,
                  accesses: [
                    { source: 'src/shared.go', line: 12, column: 5, mode: 'write' },
                    { source: 'src/shared.go', line: 28, column: 9, mode },
                  ],
                },
              ],
              mapping,
            ),
          ],
        });
        expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
      }
    }

    const columnDeltas = [
      [4, 9],
      [6, 9],
      [5, 8],
      [5, 10],
    ] as const;
    for (const [col0, col1] of columnDeltas) {
      const result = assessRaceWatchFindings(scope, [base], {
        complete: true,
        reports: [
          makeReport(
            [
              {
                fingerprint: base.fingerprint,
                accesses: [
                  { source: 'src/shared.go', line: 12, column: col0, mode: 'write' },
                  { source: 'src/shared.go', line: 28, column: col1, mode: 'read' },
                ],
              },
            ],
            mapping,
          ),
        ],
      });
      expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    }

    const reversedMatch = assessRaceWatchFindings(scope, [base], {
      complete: true,
      reports: [
        makeReport(
          [
            {
              fingerprint: base.fingerprint,
              accesses: [
                { source: 'src/shared.go', line: 28, column: 9, mode: 'read' },
                { source: 'src/shared.go', line: 12, column: 5, mode: 'write' },
              ],
            },
          ],
          mapping,
        ),
      ],
    });
    expect(reversedMatch.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('matches a generated fixture matrix against a simple reference matcher', () => {
    const matrixFindings: RaceWatchPairFinding[] = levels.map((level, index) =>
      makeFinding(index, {
        evidenceLevel: level,
        accesses: [
          makeAccess(`internal/m${index}.go`, 10 + index, 3, modes[index % modes.length]!),
          makeAccess(`internal/m${index}.go`, 30 + index, 7, modes[(index + 1) % modes.length]!),
        ],
      }),
    );
    const sourceMappings: Record<string, string> = {};
    for (let index = 0; index < matrixFindings.length; index += 1) {
      sourceMappings[`out/m${index}.go`] = `internal/m${index}.go`;
    }

    const variants = [
      'exact',
      'reversed',
      'wrong-mode',
      'column-plus-one',
      'column-minus-one',
      'line-plus-one',
      'wrong-path',
      'unmapped',
      'unrelated',
    ] as const;

    for (const complete of [true, false]) {
      for (const independentlyAttested of [true, false]) {
        for (const processSucceeded of [true, false]) {
          for (const variant of variants) {
            const target = matrixFindings[1]!;
            const reportedFindings: RaceWatchDetectorReport['findings'][number][] = [];
            const src = 'out/m1.go';
            const a0 = target.accesses[0];
            const a1 = target.accesses[1];

            if (variant === 'exact') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: src, line: a0.line, column: a0.column, mode: a0.mode },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            } else if (variant === 'reversed') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                  { source: src, line: a0.line, column: a0.column, mode: a0.mode },
                ],
              });
            } else if (variant === 'wrong-mode') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: src, line: a0.line, column: a0.column, mode: 'atomic-write' },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            } else if (variant === 'column-plus-one') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: src, line: a0.line, column: a0.column + 1, mode: a0.mode },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            } else if (variant === 'column-minus-one') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: src, line: a0.line, column: a0.column - 1, mode: a0.mode },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            } else if (variant === 'line-plus-one') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: src, line: a0.line + 1, column: a0.column, mode: a0.mode },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            } else if (variant === 'wrong-path') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: 'out/m0.go', line: a0.line, column: a0.column, mode: a0.mode },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            } else if (variant === 'unmapped') {
              reportedFindings.push({
                fingerprint: target.fingerprint,
                accesses: [
                  { source: 'out/missing.go', line: a0.line, column: a0.column, mode: a0.mode },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            } else {
              reportedFindings.push({
                fingerprint: 'unrelated-matrix',
                accesses: [
                  { source: src, line: a0.line, column: a0.column, mode: a0.mode },
                  { source: src, line: a1.line, column: a1.column, mode: a1.mode },
                ],
              });
            }

            const snapshot = {
              complete,
              reports: [
                makeReport(reportedFindings, sourceMappings, {
                  independentlyAttested,
                  processSucceeded,
                }),
              ],
            };
            expect(assessRaceWatchFindings(scope, matrixFindings, snapshot)).toEqual(
              referenceAssess(scope, matrixFindings, snapshot),
            );
          }
        }
      }
    }
  });

  it('retains duplicate rejection, stale-scope rejection, input limits, incomplete wording, and attestation gates', () => {
    const first = makeFinding(0, { evidenceLevel: 'static_tool' });
    const mapping = { 'build/pkg-0.go': 'internal/pkg-0.go' };
    const matchingReport = makeReport(
      [
        {
          fingerprint: first.fingerprint,
          accesses: [
            { source: 'build/pkg-0.go', line: 10, column: 4, mode: 'write' },
            { source: 'build/pkg-0.go', line: 40, column: 9, mode: 'read' },
          ],
        },
      ],
      mapping,
    );

    expect(() =>
      assessRaceWatchFindings(scope, [first, { ...first }], { complete: true, reports: [] }),
    ).toThrow(NormalizationError);

    expect(() =>
      assessRaceWatchFindings(scope, [first], {
        complete: true,
        reports: [{ ...matchingReport, headSha: 'b'.repeat(40) }],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      assessRaceWatchFindings(scope, [first], {
        complete: true,
        reports: [{ ...matchingReport, repositoryId: 99 }],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      assessRaceWatchFindings(scope, [first], {
        complete: true,
        reports: [{ ...matchingReport, installationId: 99 }],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      assessRaceWatchFindings(scope, [{ ...first, headSha: 'c'.repeat(40) }], {
        complete: true,
        reports: [],
      }),
    ).toThrow(NormalizationError);

    const overLimitFindings = Array.from({ length: 201 }, (_, index) => makeFinding(index));
    const overLimitReports = Array.from({ length: 100 }, () => makeReport([], {}));
    expect(() =>
      assessRaceWatchFindings(scope, overLimitFindings, {
        complete: true,
        reports: overLimitReports,
      }),
    ).toThrow(NormalizationError);

    expect(
      assessRaceWatchFindings(scope, [first], { complete: false, reports: [matchingReport] }),
    ).toMatchObject({
      card: 'RaceWatch observation availability is unknown.',
      summary: 'RaceWatch observation availability is unknown.',
      findings: [{ ...first, evidenceLevel: 'static_tool' }],
    });

    expect(assessRaceWatchFindings(scope, [first], { complete: true, reports: [] })).toMatchObject({
      card: 'No RaceWatch observations available.',
      summary: 'No RaceWatch observations available.',
      findings: [{ ...first, evidenceLevel: 'static_tool' }],
    });

    for (const blocked of [
      { ...matchingReport, independentlyAttested: false },
      { ...matchingReport, processSucceeded: false },
    ]) {
      expect(
        assessRaceWatchFindings(scope, [first], { complete: true, reports: [blocked] }),
      ).toMatchObject({
        card: 'RaceWatch observations available.',
        summary: 'RaceWatch observations available.',
        findings: [{ ...first, evidenceLevel: 'static_tool' }],
      });
    }
  });
});
