import { describe, expect, it } from 'vitest';
import { selectDocSmithLinkAttempts } from '../src/docsmith-link-attempt-selection.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const target = {
  findingId: 'finding-opaque',
  sourcePath: 'docs/guide.md',
  sourceLine: 14,
  destinationId: 'destination-opaque',
};
const attempt = {
  ...scope,
  ...target,
  source: 'static_tool' as const,
  attemptId: 'attempt-1',
  status: 'broken' as const,
};
const select = (attemptId: string) => ({ ...scope, ...target, attemptId });
const finding = {
  id: target.findingId,
  evidenceLevel: 'static_tool' as const,
  source: { path: target.sourcePath, line: target.sourceLine },
  destinationId: target.destinationId,
};

describe('DocSmith link attempt selection', () => {
  it('projects the selected success after a broken attempt regardless of delivery order', () => {
    const broken = attempt;
    const passed = { ...attempt, attemptId: 'attempt-2', status: 'passed' as const };
    const forward = selectDocSmithLinkAttempts({
      scope,
      findings: [finding],
      attempts: [broken, passed],
      selections: [select('attempt-2')],
    });
    const reversed = selectDocSmithLinkAttempts({
      scope,
      findings: [finding],
      attempts: [passed, broken],
      selections: [select('attempt-2')],
    });
    expect(forward).toEqual(reversed);
    expect(forward.checks).toEqual([
      { ...scope, ...target, source: 'static_tool', status: 'passed' },
    ]);
    expect(forward.withheld).toEqual([]);
  });

  it('projects a selected transient timeout and does not promote a static finding', () => {
    const result = selectDocSmithLinkAttempts({
      scope,
      findings: [finding],
      attempts: [{ ...attempt, status: 'transient-timeout' }],
      selections: [select(attempt.attemptId)],
    });
    expect(result.checks[0]?.status).toBe('transient-timeout');
    expect(result.checks[0]?.source).toBe('static_tool');
  });

  it('selects destinations independently when they share a source line', () => {
    const second = { ...target, findingId: 'finding-second', destinationId: 'destination-2' };
    const secondAttempt = {
      ...attempt,
      ...second,
      attemptId: 'attempt-2',
      status: 'passed' as const,
    };
    const result = selectDocSmithLinkAttempts({
      scope,
      findings: [
        finding,
        { ...finding, id: 'finding-second', destinationId: second.destinationId },
      ],
      attempts: [attempt, secondAttempt],
      selections: [
        select(attempt.attemptId),
        {
          ...select('attempt-2'),
          findingId: second.findingId,
          destinationId: second.destinationId,
        },
      ],
    });
    expect(result.checks.map(({ destinationId, status }) => [destinationId, status])).toEqual([
      [target.destinationId, 'broken'],
      [second.destinationId, 'passed'],
    ]);
  });

  it('collapses identical replays and withholds a contradictory selected attempt', () => {
    const replay = selectDocSmithLinkAttempts({
      scope,
      findings: [finding],
      attempts: [attempt, attempt],
      selections: [select(attempt.attemptId)],
    });
    expect(replay.checks).toHaveLength(1);

    const contradictory = selectDocSmithLinkAttempts({
      scope,
      findings: [finding],
      attempts: [attempt, { ...attempt, status: 'passed' }],
      selections: [select(attempt.attemptId)],
    });
    expect(contradictory.checks).toEqual([]);
    expect(contradictory.withheld[0]?.reason).toBe('contradictory-attempt');
  });

  it('withholds absent and stale selections', () => {
    const absent = selectDocSmithLinkAttempts({
      scope,
      findings: [finding],
      attempts: [],
      selections: [select('missing')],
    });
    expect(absent.checks).toEqual([]);
    expect(absent.withheld[0]?.reason).toBe('selected-attempt-absent');

    const stale = selectDocSmithLinkAttempts({
      scope,
      findings: [finding],
      attempts: [{ ...attempt, headSha: 'b'.repeat(40) }],
      selections: [select(attempt.attemptId)],
    });
    expect(stale.checks).toEqual([]);
    expect(stale.withheld[0]?.reason).toBe('stale-selection');
  });

  it('keeps empty inventories empty', () => {
    expect(
      selectDocSmithLinkAttempts({ scope, findings: [finding], attempts: [], selections: [] }),
    ).toEqual({
      checks: [],
      withheld: [],
    });
  });
});
