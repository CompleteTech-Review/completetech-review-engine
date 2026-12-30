import { describe, expect, it } from 'vitest';
import {
  assessJcstressRaceWatchFindings,
  type NormalizedJcstressSnapshot,
} from '../src/racewatch-jcstress-results.js';

const scope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const findings = [
  {
    fingerprint: 'finding-forbidden',
    headSha: scope.headSha,
    evidenceLevel: 'model_inferred' as const,
  },
  { fingerprint: 'finding-clean', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
  {
    fingerprint: 'finding-strong',
    headSha: scope.headSha,
    evidenceLevel: 'runtime_verified' as const,
  },
];

const report: NormalizedJcstressSnapshot = {
  repositoryId: scope.repositoryId,
  headSha: scope.headSha,
  complete: true,
  executions: [
    {
      testId: 'actor.MessagePassing',
      executionId: 'exec-1',
      harnessError: false,
      results: [
        { outcome: '0, 0', classification: 'forbidden', observedCount: 3 },
        { outcome: '0, 1', classification: 'acceptable', observedCount: 17 },
        { outcome: '1, 0', classification: 'interesting', observedCount: 2 },
        { outcome: '1, 1', classification: 'unobserved', observedCount: 0 },
        { outcome: '?, ?', classification: 'unclassified', observedCount: 4 },
      ],
    },
    {
      testId: 'actor.OtherTest',
      executionId: 'exec-2',
      harnessError: false,
      results: [{ outcome: '0, 0', classification: 'forbidden', observedCount: 9 }],
    },
  ],
};

const bindings = [
  {
    testId: 'actor.MessagePassing',
    executionId: 'exec-1',
    outcome: '0, 0',
    findingFingerprint: 'finding-forbidden',
    verification: 'test' as const,
  },
  {
    testId: 'actor.MessagePassing',
    executionId: 'exec-1',
    outcome: '0, 1',
    findingFingerprint: 'finding-clean',
    verification: 'test' as const,
  },
  {
    testId: 'actor.OtherTest',
    executionId: 'exec-2',
    outcome: '0, 0',
    findingFingerprint: 'finding-clean',
    verification: 'runtime' as const,
  },
];

describe('normalized jcstress RaceWatch assessment', () => {
  it('promotes only a positive forbidden outcome bound to its exact test execution and fingerprint', () => {
    const result = assessJcstressRaceWatchFindings(scope, findings, report, bindings);
    expect(result.findings.map((finding) => finding.evidenceLevel)).toEqual([
      'test_reproduced',
      'runtime_verified',
      'runtime_verified',
    ]);
    expect(result.card).toBe('RaceWatch observations available.');
    expect(result.summary).toBe(result.card);
  });

  it('does not promote acceptable, interesting, unobserved, unclassified or harness-error results', () => {
    const classifications = ['acceptable', 'interesting', 'unobserved', 'unclassified'] as const;
    for (const classification of classifications) {
      const changed: NormalizedJcstressSnapshot = {
        ...report,
        executions: [
          {
            ...report.executions[0]!,
            results: [{ outcome: '0, 0', classification, observedCount: 12 }],
          },
        ],
      };
      const result = assessJcstressRaceWatchFindings(scope, [findings[0]!], changed, [
        bindings[0]!,
      ]);
      expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    }
    const failed: NormalizedJcstressSnapshot = {
      ...report,
      executions: [
        {
          ...report.executions[0]!,
          harnessError: true,
          results: [{ outcome: '0, 0', classification: 'forbidden' as const, observedCount: 12 }],
        },
      ],
    };
    expect(
      assessJcstressRaceWatchFindings(scope, [findings[0]!], failed, [bindings[0]!]).findings[0]
        ?.evidenceLevel,
    ).toBe('model_inferred');
  });

  it('requires positive counts, rejects conflicting classifications, and preserves stronger levels', () => {
    const zero: NormalizedJcstressSnapshot = {
      ...report,
      executions: [
        {
          ...report.executions[0]!,
          results: [{ outcome: '0, 0', classification: 'forbidden' as const, observedCount: 0 }],
        },
      ],
    };
    expect(
      assessJcstressRaceWatchFindings(scope, [findings[0]!], zero, [bindings[0]!]).findings[0]
        ?.evidenceLevel,
    ).toBe('model_inferred');
    const conflict: NormalizedJcstressSnapshot = {
      ...report,
      executions: [
        {
          ...report.executions[0]!,
          results: [
            { outcome: '0, 0', classification: 'forbidden' as const, observedCount: 2 },
            { outcome: '0, 0', classification: 'acceptable' as const, observedCount: 2 },
          ],
        },
      ],
    };
    expect(
      assessJcstressRaceWatchFindings(scope, [findings[0]!], conflict, [bindings[0]!]).findings[0]
        ?.evidenceLevel,
    ).toBe('model_inferred');
    expect(
      assessJcstressRaceWatchFindings(scope, [findings[2]!], report, [
        { ...bindings[0]!, findingFingerprint: findings[2]!.fingerprint },
      ]).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('keeps equal labels scoped to their test and does not promote incomplete snapshots', () => {
    const otherTestBinding = [{ ...bindings[0]!, testId: 'actor.OtherTest' }];
    expect(
      assessJcstressRaceWatchFindings(scope, [findings[0]!], report, otherTestBinding).findings[0]
        ?.evidenceLevel,
    ).toBe('model_inferred');
    const incomplete = { ...report, complete: false };
    const result = assessJcstressRaceWatchFindings(scope, [findings[0]!], incomplete, [
      bindings[0]!,
    ]);
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.card).toBe('RaceWatch observation availability is unknown.');
    expect(result.summary).toBe(result.card);
  });

  it('rejects stale heads and wrong repositories and reports empty evidence on card and summary', () => {
    expect(() =>
      assessJcstressRaceWatchFindings(
        scope,
        findings,
        { ...report, headSha: 'b'.repeat(40) },
        bindings,
      ),
    ).toThrow();
    expect(() =>
      assessJcstressRaceWatchFindings(scope, findings, { ...report, repositoryId: 21 }, bindings),
    ).toThrow();
    const empty = assessJcstressRaceWatchFindings(scope, [], { ...report, executions: [] }, []);
    expect(empty.findings).toEqual([]);
    expect(empty.card).toBe('No RaceWatch observations available.');
    expect(empty.summary).toBe(empty.card);
  });
});
