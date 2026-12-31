import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreHookNamespaceFit as review,
  type VeleroRestoreHookNamespaceFitInput as Input,
} from '../src/velero-restore-hook-namespace-fit.js';

type Workload = Input['workloads'][number];
type Hook = Workload['hooks'][number];

const mapping = {
  sourceNamespace: 'blue',
  destinationNamespace: 'green',
  source: { file: 'restore.yaml', line: 4 },
};
const hook: Hook = {
  id: 'hook-1',
  name: 'init',
  selectionPhase: 'destination',
  baseline: {
    namespaces: ['blue'],
    otherCriteria: 'match',
    source: { file: 'before/hooks.yaml', line: 2 },
  },
  current: {
    namespaces: ['blue'],
    otherCriteria: 'match',
    source: { file: 'after/hooks.yaml', line: 7 },
  },
};
const workload: Workload = {
  kind: 'Deployment',
  namespace: 'blue',
  name: 'api',
  source: { file: 'workloads.yaml', line: 12 },
  restoreSelection: 'included',
  hooks: [hook],
};
const plan: Input = { mappingsComplete: true, mappings: [mapping], workloads: [workload] };

function assess(changes: Partial<Hook>, input: Partial<Input> = {}) {
  return review({
    ...plan,
    workloads: [{ ...workload, hooks: [{ ...hook, ...changes }] }],
    ...input,
  }).assessments[0];
}

describe('reviewVeleroRestoreHookNamespaceFit', () => {
  it('attributes a lost destination match to the source object, mapping and retained hook', () => {
    const report = review(plan);
    expect(report).toEqual({
      checkerVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      assessments: [
        {
          workload: { kind: 'Deployment', namespace: 'blue', name: 'api', source: workload.source },
          destination: {
            kind: 'Deployment',
            namespace: 'green',
            name: 'api',
            source: mapping.source,
          },
          hook,
          status: 'lost-selection',
          uncertaintyReasons: [],
          observedRestoreFailure: false,
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const result = report.assessments[0];
    expect(result?.workload.source).not.toBe(workload.source);
    expect(result?.destination?.source).not.toBe(mapping.source);
    expect(result?.hook.current.source).not.toBe(hook.current.source);
    expect(result?.hook.baseline.source).not.toBe(hook.baseline.source);
  });

  it('preserves explicit identity, coordinated selector edits and source-phase matches', () => {
    expect(assess({}, { mappings: [{ ...mapping, destinationNamespace: 'blue' }] })).toMatchObject({
      status: 'matches',
      destination: { namespace: 'blue' },
    });
    expect(assess({ current: { ...hook.current, namespaces: ['green'] } })?.status).toBe('matches');
    expect(assess({ selectionPhase: 'source' })?.status).toBe('matches');
    const both = ['blue', 'green'];
    expect(
      assess({
        baseline: { ...hook.baseline, namespaces: both },
        current: { ...hook.current, namespaces: both },
      })?.status,
    ).toBe('matches');
  });

  it('requires prior selection and isolates selector edits and unrelated criteria', () => {
    expect(assess({ baseline: { ...hook.baseline, namespaces: ['red'] } })?.status).toBe(
      'not-previously-selected',
    );
    expect(assess({ baseline: { ...hook.baseline, otherCriteria: 'no-match' } })?.status).toBe(
      'not-previously-selected',
    );
    expect(assess({ current: { ...hook.current, namespaces: ['red'] } })?.status).toBe(
      'other-mismatch',
    );
    expect(assess({ current: { ...hook.current, otherCriteria: 'no-match' } })?.status).toBe(
      'other-mismatch',
    );
  });

  it('distinguishes equal workload names by kind and source namespace and excludes out-of-scope objects', () => {
    const report = review({
      ...plan,
      mappings: [mapping, { ...mapping, sourceNamespace: 'red', destinationNamespace: 'red' }],
      workloads: [
        { ...workload, namespace: 'red' },
        { ...workload, kind: 'Job', restoreSelection: 'excluded' },
        workload,
      ],
    });
    expect(
      report.assessments.map(({ workload: w, status }) => [w.kind, w.namespace, status]),
    ).toEqual([
      ['Deployment', 'blue', 'lost-selection'],
      ['Deployment', 'red', 'not-previously-selected'],
      ['Job', 'blue', 'excluded'],
    ]);
  });

  it('never infers missing mappings or chooses between destinations', () => {
    for (const [input, reason] of [
      [{ mappingsComplete: false }, 'incomplete-mappings'],
      [{ mappings: [{ ...mapping, sourceNamespace: 'red' }] }, 'missing-mapping'],
      [
        { mappings: [mapping, { ...mapping, destinationNamespace: 'red' }] },
        'ambiguous-destination',
      ],
    ] as const) {
      expect(assess({}, input)).toMatchObject({
        status: 'unknown',
        destination: null,
        uncertaintyReasons: [reason],
      });
    }
  });

  it('treats two sources targeting one object as ambiguous, ignoring excluded sources', () => {
    const second = { ...workload, namespace: 'red' };
    const mappings = [mapping, { ...mapping, sourceNamespace: 'red' }];
    const run = (other: Workload) => review({ ...plan, mappings, workloads: [workload, other] });
    expect(run(second).assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['destination-collision'],
    });
    expect(run({ ...second, hooks: [] }).assessments[0]?.status).toBe('unknown');
    expect(run({ ...second, restoreSelection: 'excluded' }).assessments[0]?.status).toBe(
      'lost-selection',
    );
    expect(run({ ...second, kind: 'Job' }).assessments[0]?.status).toBe('lost-selection');
  });

  it('requires known phase, restore inclusion and complete selector facts', () => {
    expect(assess({ selectionPhase: 'unknown' })).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['unknown-selection-phase'],
    });
    expect(assess({}, { workloads: [{ ...workload, restoreSelection: 'unknown' }] })).toMatchObject(
      { status: 'unknown', uncertaintyReasons: ['unknown-restore-selection'] },
    );
    for (const field of ['baseline', 'current'] as const) {
      expect(assess({ [field]: { ...hook[field], namespaces: null } })?.status).toBe('unknown');
      expect(assess({ [field]: { ...hook[field], otherCriteria: 'unknown' } })?.status).toBe(
        'unknown',
      );
    }
  });

  it('canonicalizes sets and repeated names without mutating or relying on input order', () => {
    const first = {
      ...hook,
      baseline: { ...hook.baseline, namespaces: ['red', 'blue', 'red'] },
      current: { ...hook.current, namespaces: ['blue', 'red'] },
    };
    const second = { ...hook, id: 'hook-2', selectionPhase: 'unknown' } as const;
    const api = { ...workload, hooks: [second, first] };
    const job = { ...workload, kind: 'Job' };
    const input = { ...plan, workloads: [job, api] };
    const original = structuredClone(input);
    const report = review(input);
    expect(input).toEqual(original);
    expect(report).toEqual(
      review({ ...plan, workloads: [{ ...api, hooks: [first, second] }, job] }),
    );
    expect(report.assessments.map(({ hook: h, status }) => [h.id, status])).toEqual([
      ['hook-1', 'lost-selection'],
      ['hook-2', 'unknown'],
      ['hook-1', 'lost-selection'],
    ]);
  });

  it('keeps uncertainty local and consistent when candidate order changes', () => {
    const mappings = [
      mapping,
      { ...mapping, destinationNamespace: 'red' },
      { ...mapping, sourceNamespace: 'gold', destinationNamespace: 'gold' },
    ];
    const workloads: Workload[] = [
      { ...workload, hooks: [{ ...hook, selectionPhase: 'unknown' }] },
      { ...workload, namespace: 'gold' },
    ];
    const report = review({ ...plan, workloads, mappings });
    expect(report).toEqual(review({ ...plan, workloads, mappings: mappings.toReversed() }));
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['ambiguous-destination', 'unknown-selection-phase'],
    });
    expect(report.assessments[1]?.status).toBe('not-previously-selected');
  });

  it('accepts the workload and hook limits and counts all hooks across workloads', () => {
    const hooks = Array.from({ length: 10 }, (_, i) => ({ ...hook, id: String(i) }));
    const workloads = Array.from({ length: 1000 }, (_, i) => ({
      ...workload,
      name: String(i),
      hooks,
    }));
    expect(review({ ...plan, workloads }).assessments).toHaveLength(10000);
    workloads[0] = { ...workload, hooks: [...hooks, hook] };
    expect(() => review({ ...plan, workloads })).toThrow(/^invalid normalized input$/);
  });

  it('rejects malformed, duplicate, sparse and oversized input with a fixed diagnostic', () => {
    const invalidHook = (changes: object) => ({ ...workload, hooks: [{ ...hook, ...changes }] });
    for (const bad of [
      null,
      {},
      { mappingsComplete: 1 },
      { mappings: new Array(1) },
      { mappings: [mapping, mapping] },
      { mappings: [{ ...mapping, source: { file: '../bad', line: 1 } }] },
      { mappings: [{ ...mapping, destinationNamespace: 'bad name' }] },
      { workloads: [workload, workload] },
      { workloads: new Array(1) },
      { workloads: [{ ...workload, source: { file: 'a', line: 0 } }] },
      { workloads: [{ ...workload, hooks: new Array(1) }] },
      { workloads: [{ ...workload, hooks: [hook, hook] }] },
      { workloads: [invalidHook({ selectionPhase: 'default' })] },
      { workloads: [invalidHook({ id: 'x'.repeat(129) })] },
      { workloads: [invalidHook({ baseline: { ...hook.baseline, namespaces: new Array(1) } })] },
      {
        workloads: [
          invalidHook({ current: { ...hook.current, source: { file: '/bad', line: 1 } } }),
        ],
      },
      { workloads: Array.from({ length: 1001 }, (_, i) => ({ ...workload, name: String(i) })) },
      {
        mappings: Array.from({ length: 1001 }, (_, i) => ({
          ...mapping,
          sourceNamespace: String(i),
        })),
      },
      {
        workloads: [
          invalidHook({ current: { ...hook.current, namespaces: Array(1001).fill('blue') } }),
        ],
      },
      {
        workloads: [
          {
            ...workload,
            hooks: Array.from({ length: 20 }, (_, i) => ({
              ...hook,
              id: String(i),
              current: { ...hook.current, namespaces: Array(1000).fill('blue') },
            })),
          },
        ],
      },
    ]) {
      const input = bad === null || !Object.keys(bad).length ? bad : { ...plan, ...bad };
      expect(() => review(input as Input)).toThrow(/^invalid normalized input$/);
    }
  });
});
