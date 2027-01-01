import { describe, expect, it } from 'vitest';
import {
  compareHelmJobBackoffDeadlineFit,
  type HelmJobBackoffDocument,
  type HelmJobBackoffRender,
} from '../src/helm-job-backoff-deadline-fit.js';

const job = {
  apiVersion: 'batch/v1',
  kind: 'Job',
  name: 'migrate',
  documentIndex: 0,
  completions: 1,
  parallelism: 1,
  restartPolicy: 'Never',
  backoffLimit: 2,
  activeDeadlineSeconds: 16,
  minimumAttemptSeconds: [3, 4, 100],
  minimumDelaySeconds: [2, 6],
} as const;

function render(...documents: HelmJobBackoffDocument[]): HelmJobBackoffRender {
  return {
    chartName: 'batch',
    renderContext: 'staging',
    completeness: 'complete',
    templates: [{ path: 'templates/jobs.yaml', documents }],
  };
}

const compare = (after: HelmJobBackoffDocument, before: HelmJobBackoffDocument = job) =>
  compareHelmJobBackoffDeadlineFit({ before: render(before), after: render(after) });

describe('Helm Job retry starts within activeDeadlineSeconds', () => {
  it('flags a final start exactly at a shortened deadline with fixed backoff and a moved source', () => {
    const after = { ...job, documentIndex: 7, activeDeadlineSeconds: 15, raw: 'discard-me' };
    const result = compareHelmJobBackoffDeadlineFit({
      before: render(job),
      after: { ...render(), templates: [{ path: 'templates/new.yaml', documents: [after] }] },
    });
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.observations).toMatchObject([
      {
        before: { status: 'fits', allowedAttempts: 3 },
        after: {
          status: 'unreachable',
          allowedAttempts: 3,
          firstUnreachableAttempt: 3,
          earliestStartSeconds: '15',
          activeDeadlineSeconds: 15,
        },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.findings).toEqual([
      {
        code: 'newly-unreachable-attempt',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'migrate',
        firstNewlyUnreachableAttempt: 3,
        beforeSource: { templatePath: 'templates/jobs.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/new.yaml', documentIndex: 7 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('discard-me');
  });

  it('counts the initial start at zero even if it cannot finish before the deadline', () => {
    const only = {
      ...job,
      backoffLimit: 0,
      minimumAttemptSeconds: [100],
      minimumDelaySeconds: [],
      activeDeadlineSeconds: 1,
    };
    expect(compare(only).observations[0]?.after).toMatchObject({
      status: 'fits',
      allowedAttempts: 1,
    });
    expect(
      compare({ ...job, minimumAttemptSeconds: [0, 0], minimumDelaySeconds: [0, 0] }).findings,
    ).toEqual([]);
  });

  it('reports only newly blocked ordinals, including an earlier cutoff and an extended retry budget', () => {
    const blocked = { ...job, activeDeadlineSeconds: 10 };
    expect(compare(blocked, blocked).findings).toEqual([]);
    expect(compare(job, blocked).findings).toEqual([]);
    expect(compare({ ...job, activeDeadlineSeconds: 5 }, blocked).findings).toMatchObject([
      { firstNewlyUnreachableAttempt: 2 },
    ]);
    const extended = { ...blocked, backoffLimit: 3, minimumDelaySeconds: [2, 6, 1] };
    const result = compare(extended, blocked);
    expect(result.observations[0]?.after).toMatchObject({ firstUnreachableAttempt: 3 });
    expect(result.findings).toMatchObject([{ firstNewlyUnreachableAttempt: 4 }]);
    expect(compare(blocked, extended).findings).toEqual([]);
  });

  it('keeps exact cumulative seconds beyond the safe integer range and serializes them', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const result = compare({
      ...job,
      activeDeadlineSeconds: max,
      minimumAttemptSeconds: [max - 1, 2],
      minimumDelaySeconds: [0, 1],
    });
    expect(result.observations[0]?.after).toMatchObject({
      firstUnreachableAttempt: 3,
      earliestStartSeconds: '9007199254740993',
    });
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it.each([
    'minimumAttemptSeconds',
    'minimumDelaySeconds',
    'completions',
    'parallelism',
    'restartPolicy',
    'backoffLimit',
    'activeDeadlineSeconds',
  ] as const)('leaves missing %s unassessed on either side', (field) => {
    const { [field]: _omitted, ...missing } = job;
    expect(compare(missing).observations[0]?.after.status).toBe('unknown');
    expect(compare({ ...job, activeDeadlineSeconds: 5 }, missing).findings).toEqual([]);
  });

  it.each([
    [{ suspend: true }, 'suspended'],
    [{ completionMode: 'Indexed' }, 'unsupported-mode'],
    [{ completionMode: 'Other' }, 'unsupported-mode'],
    [{ backoffLimitPerIndex: 1 }, 'unsupported-mode'],
    [{ maxFailedIndexes: 0 }, 'unsupported-mode'],
    [{ completions: 2 }, 'unsupported-counts'],
    [{ parallelism: 0 }, 'unsupported-counts'],
    [{ parallelism: 2 }, 'unsupported-counts'],
    [{ restartPolicy: 'OnFailure' }, 'unsupported-restart-policy'],
    [{ activeDeadlineSeconds: null }, 'missing-deadline'],
    [{ minimumAttemptSeconds: [1] }, 'incomplete-timings'],
    [{ minimumDelaySeconds: [1] }, 'incomplete-timings'],
  ] as const)('does not infer a retry schedule for %o', (fields, reason) => {
    const result = compare({ ...job, activeDeadlineSeconds: 1, ...fields });
    expect(result.observations[0]?.after).toMatchObject({ status: 'unknown', reason });
    expect(result.findings).toEqual([]);
  });

  it('matches only retained names and namespaces and is invariant to document order', () => {
    const named = { ...job, namespace: 'tools', documentIndex: 1 };
    const removed = { ...job, name: 'removed', documentIndex: 2 };
    const added = { ...removed, name: 'added', activeDeadlineSeconds: 1 };
    const changed = { ...named, completionMode: 'NonIndexed', minimumDelaySeconds: [3, 6] };
    const first = compareHelmJobBackoffDeadlineFit({
      before: render(job, named, removed),
      after: render(added, changed, job),
    });
    expect(first).toEqual(
      compareHelmJobBackoffDeadlineFit({
        before: render(removed, named, job),
        after: render(job, changed, added),
      }),
    );
    expect(first.observations).toHaveLength(2);
    expect(first.findings).toMatchObject([{ namespace: 'tools', firstNewlyUnreachableAttempt: 3 }]);
  });

  it.each([
    [{ completeness: 'incomplete' }, 'render-unavailable'],
    [{ completeness: 'failed' }, 'render-unavailable'],
    [{ renderContext: 'production' }, 'incomparable-render-context'],
    [{ chartName: 'other' }, 'incomparable-render-context'],
  ] as const)('avoids comparisons across %o', (change, code) => {
    const result = compareHelmJobBackoffDeadlineFit({
      before: { ...render(job), ...change },
      after: render({ ...job, activeDeadlineSeconds: 1 }),
    });
    expect(result).toEqual({
      observations: [],
      findings: [],
      diagnostics: [{ code, evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });
  });

  it.each([
    { minimumDelaySeconds: [0, -1] },
    { minimumAttemptSeconds: [0.5, 1] },
    { minimumAttemptSeconds: [0, Number.MAX_SAFE_INTEGER + 1] },
    { minimumDelaySeconds: [1, Number.NaN] },
    { activeDeadlineSeconds: 0 },
    { backoffLimit: -1 },
    { backoffLimit: Number.MAX_SAFE_INTEGER },
    { minimumDelaySeconds: new Array<number>(10001) },
  ])('rejects invalid or oversized budget data %#', (change) => {
    expect(() => compare({ ...job, ...change })).toThrow('invalid normalized input');
  });

  it('bounds total timing values across distinct Jobs, including reused arrays', () => {
    const zeros = new Array<number>(10_000).fill(0);
    const jobs = Array.from({ length: 5 }, (_, documentIndex) => ({
      ...job,
      documentIndex,
      name: 'job-' + documentIndex,
      backoffLimit: 10_000,
      minimumAttemptSeconds: zeros,
      minimumDelaySeconds: zeros,
    }));
    const before = render(...jobs);
    expect(compareHelmJobBackoffDeadlineFit({ before, after: before }).observations).toHaveLength(
      5,
    );
    const after = render(...jobs, { ...job, documentIndex: 5 });
    expect(() => compareHelmJobBackoffDeadlineFit({ before, after })).toThrow(
      'invalid normalized input',
    );
  });

  it('rejects duplicate identities, conflicting locations, unsafe paths and excessive document counts', () => {
    for (const after of [
      render(job, { ...job, documentIndex: 1 }),
      render(job, { ...job, name: 'other' }),
      { ...render(), templates: [{ path: '../jobs.yaml', documents: [job] }] },
      render(...new Array<typeof job>(10001).fill(job)),
    ]) {
      expect(() => compareHelmJobBackoffDeadlineFit({ before: render(job), after })).toThrow(
        'invalid normalized input',
      );
    }
  });
});
