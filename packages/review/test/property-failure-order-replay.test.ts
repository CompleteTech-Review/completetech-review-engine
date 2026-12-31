import { describe, expect, it } from 'vitest';
import {
  evaluateTestPilotPropertyFailures,
  type TestPilotPropertySnapshot,
} from '../src/testpilot-property-failures.js';

const scope = { installationId: 101, repositoryId: 202, headSha: 'a'.repeat(40) };

function fixture(): TestPilotPropertySnapshot {
  const suites = [
    { ...scope, suiteId: 'suite|z', tool: 'hypothesis' as const },
    { ...scope, suiteId: 'suite|a', tool: 'hypothesis' as const },
    { ...scope, suiteId: 'suite|fc', tool: 'fast-check' as const },
  ];
  const runs = [
    {
      ...scope,
      runId: 'run old',
      suiteId: 'suite|z',
      tool: 'hypothesis' as const,
      sequence: 1,
      attested: true,
    },
    {
      ...scope,
      runId: 'run newer',
      suiteId: 'suite|z',
      tool: 'hypothesis' as const,
      sequence: 2,
      attested: true,
    },
    {
      ...scope,
      runId: 'run fc',
      suiteId: 'suite|fc',
      tool: 'fast-check' as const,
      sequence: 1,
      attested: true,
    },
    {
      ...scope,
      runId: 'run py',
      suiteId: 'suite|a',
      tool: 'hypothesis' as const,
      sequence: 1,
      attested: false,
    },
  ];
  const cases = [
    {
      ...scope,
      caseId: 'case z',
      suiteId: 'suite|z',
      tool: 'hypothesis' as const,
      propertyName: 'same property',
    },
    {
      ...scope,
      caseId: 'case 2',
      suiteId: 'suite|fc',
      tool: 'fast-check' as const,
      propertyName: 'same property',
    },
    {
      ...scope,
      caseId: 'case 1',
      suiteId: 'suite|a',
      tool: 'hypothesis' as const,
      propertyName: 'same property',
    },
  ];
  const attempt = (
    tool: 'hypothesis' | 'fast-check',
    suiteId: string,
    runId: string,
    caseId: string,
    number: number,
    status: 'failed_confirmed' | 'passed',
    attested: boolean,
    matchedFindingId: string | null,
  ) => ({
    ...scope,
    tool,
    tier: 1 as const,
    suiteId,
    runId,
    caseId,
    propertyName: 'same property',
    attempt: number,
    status,
    counterexampleConfirmed: status === 'failed_confirmed',
    attested,
    matchedFindingId,
  });
  return {
    scope,
    complete: true,
    findings: [
      { id: 'finding-z', evidenceLevel: 'model_inferred' },
      { id: 'finding-a', evidenceLevel: 'static_tool' },
    ],
    suites,
    runs,
    cases,
    attempts: [
      attempt(
        'hypothesis',
        'suite|z',
        'run old',
        'case z',
        1,
        'failed_confirmed',
        true,
        'finding-z',
      ),
      attempt('hypothesis', 'suite|z', 'run old', 'case z', 2, 'passed', true, 'finding-z'),
      attempt('hypothesis', 'suite|z', 'run newer', 'case z', 1, 'passed', true, 'finding-z'),
      attempt(
        'fast-check',
        'suite|fc',
        'run fc',
        'case 2',
        1,
        'failed_confirmed',
        true,
        'finding-a',
      ),
      attempt(
        'hypothesis',
        'suite|a',
        'run py',
        'case 1',
        1,
        'failed_confirmed',
        true,
        'finding-a',
      ),
    ],
  };
}

function independentOracle(snapshot: TestPilotPropertySnapshot) {
  const runs = new Map(snapshot.runs.map((run) => [run.runId, run]));
  const latest = new Map<string, (typeof snapshot.attempts)[number]>();
  for (const candidate of snapshot.attempts) {
    const run = runs.get(candidate.runId)!;
    const key = JSON.stringify([candidate.tool, candidate.suiteId, candidate.caseId]);
    const current = latest.get(key);
    const currentRun = current && runs.get(current.runId)!;
    if (
      !current ||
      run.sequence > currentRun!.sequence ||
      (run.sequence === currentRun!.sequence && candidate.attempt > current.attempt) ||
      (run.sequence === currentRun!.sequence &&
        candidate.attempt === current.attempt &&
        run.runId < currentRun!.runId)
    )
      latest.set(key, candidate);
  }
  return [...latest.values()]
    .sort(
      (a, b) =>
        (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0) ||
        (a.suiteId < b.suiteId ? -1 : a.suiteId > b.suiteId ? 1 : 0) ||
        (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0),
    )
    .map((attempt) => ({
      tool: attempt.tool,
      suiteId: attempt.suiteId,
      caseId: attempt.caseId,
      runId: attempt.runId,
      latestAttempt: attempt.attempt,
    }));
}

function permute<T>(items: T[], offset = 0): T[][] {
  if (offset === items.length) return [[]];
  return items.flatMap((item, index) => {
    const rest = items.filter((_, candidate) => candidate !== index);
    return permute(rest, offset + 1).map((tail) => [item, ...tail]);
  });
}

describe('property failure replay ordering', () => {
  it('returns an identical complete projection for equivalent Hypothesis and fast-check arrival orders', () => {
    const original = fixture();
    const expectedOrder = independentOracle(original);
    const orders = [
      original.attempts,
      [...original.attempts].reverse(),
      ...permute(original.attempts),
    ];
    const baseline = evaluateTestPilotPropertyFailures(original);

    for (const attempts of orders) {
      const replay = evaluateTestPilotPropertyFailures({
        ...original,
        suites: [...original.suites].reverse(),
        runs: [...original.runs].reverse(),
        cases: [...original.cases].reverse(),
        attempts,
      });
      expect(replay).toEqual(baseline);
      expect(
        replay.properties.map(({ tool, suiteId, caseId, runId, latestAttempt }) => ({
          tool,
          suiteId,
          caseId,
          runId,
          latestAttempt,
        })),
      ).toEqual(expectedOrder);
    }
  });

  it('deduplicates exact observations in every arrival order', () => {
    const original = fixture();
    const repeated = [...original.attempts, original.attempts[2]!];
    const forward = evaluateTestPilotPropertyFailures({ ...original, attempts: repeated });
    const reverse = evaluateTestPilotPropertyFailures({
      ...original,
      attempts: [...repeated].reverse(),
    });
    expect(reverse).toEqual(forward);
  });

  it('selects the same run when sequence and attempt number tie', () => {
    const original = fixture();
    const attempt = original.attempts[0]!;
    const tiedRuns = ['run-A', 'run-B'].map((runId) => ({
      ...scope,
      runId,
      suiteId: attempt.suiteId,
      tool: attempt.tool,
      sequence: 1,
      attested: true,
    }));
    const tiedAttempts = tiedRuns.map((run) => ({ ...attempt, runId: run.runId }));
    const snapshot = {
      ...original,
      runs: tiedRuns,
      cases: original.cases.filter((propertyCase) => propertyCase.caseId === attempt.caseId),
      suites: original.suites.filter((suite) => suite.suiteId === attempt.suiteId),
      attempts: tiedAttempts,
    };

    const forward = evaluateTestPilotPropertyFailures(snapshot);
    const reverse = evaluateTestPilotPropertyFailures({
      ...snapshot,
      runs: [...tiedRuns].reverse(),
      attempts: [...tiedAttempts].reverse(),
    });

    expect(forward).toEqual(reverse);
    expect(forward.properties[0]?.runId).toBe('run-A');
  });

  it('rejects conflicting observations at an ambiguous sequence in either arrival order', () => {
    const original = fixture();
    const runs = [
      ...original.runs,
      {
        ...scope,
        runId: 'run conflict',
        suiteId: 'suite|z',
        tool: 'hypothesis' as const,
        sequence: 1,
        attested: true,
      },
    ];
    const first = original.attempts[0]!;
    const conflicting = {
      ...first,
      runId: 'run conflict',
      status: 'passed' as const,
      counterexampleConfirmed: false,
    };
    for (const attempts of [
      [first, conflicting],
      [conflicting, first],
    ]) {
      expect(() =>
        evaluateTestPilotPropertyFailures({
          ...original,
          runs,
          attempts: [...original.attempts.slice(1), ...attempts],
        }),
      ).toThrow('Conflicting property attempt record');
    }
  });
});
