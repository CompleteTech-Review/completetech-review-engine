import { describe, expect, it, vi } from 'vitest';

type ObjectKey = `${'label' | 'issue' | 'blocked_by' | 'view' | 'field_option'}:${string}`;
type Action = 'create' | 'update' | 'no_op';
type Binding = Readonly<{ repository: string; session: string; version: number; digest: string }>;
type Observation = Readonly<{ key: ObjectKey; id: string; digest: string }>;
type Operation = Readonly<{ key: ObjectKey; digest: string }> &
  (Readonly<{ action: 'create' }> | Readonly<{ action: 'update' | 'no_op'; id: string }>);
type Verified = Observation & Readonly<{ action: Action; startedAtMs: number | null }>;
type Receipt = Readonly<{
  binding: Binding;
  counts: Readonly<Record<Action, number>>;
  objects: readonly Verified[];
}>;
type State = Readonly<{
  binding: Binding;
  plan: readonly Operation[];
  verified: readonly Verified[];
  awaitingReadbackSinceMs: number | null;
  lastWriteAtMs: number | null;
  receipt: Receipt | null;
}>;
type Event = Readonly<{ binding: Binding }> &
  (
    | Readonly<{ type: 'begin_write'; key: ObjectKey; atMs: number }>
    | Readonly<{ type: 'read_back'; key: ObjectKey; observation: Observation | null }>
    | Readonly<{ type: 'finalize' }>
  );

const binding = Object.freeze({
  repository: 'fixture-repository',
  session: 'fixture-session',
  version: 3,
  digest: 'fixture-draft-3',
});
const minimumWriteIntervalMs = 25;

function createState(plan: readonly Operation[]): State {
  if (plan.length === 0) throw new Error('empty plan');
  if (new Set(plan.map(({ key }) => key)).size !== plan.length) throw new Error('duplicate key');
  if (
    plan.some(
      ({ key, action }) =>
        action === 'update' && (key.startsWith('view:') || key.startsWith('field_option:')),
    )
  ) {
    throw new Error('existing view or field option must be preserved');
  }
  return Object.freeze({
    binding,
    plan: Object.freeze(plan.map((operation) => Object.freeze({ ...operation }))),
    verified: Object.freeze([]),
    awaitingReadbackSinceMs: null,
    lastWriteAtMs: null,
    receipt: null,
  });
}

// The reference model uses plain data. The synthetic project is a separate test fixture.
function advance(state: State, event: Event): State {
  const draft = state.binding;
  const candidate = event.binding;
  if (
    draft.repository !== candidate.repository ||
    draft.session !== candidate.session ||
    draft.version !== candidate.version ||
    draft.digest !== candidate.digest
  ) {
    throw new Error('draft binding mismatch');
  }
  if (event.type === 'finalize') {
    if (state.receipt) return state;
    if (state.verified.length !== state.plan.length) throw new Error('incomplete readback');
    const counts = { create: 0, update: 0, no_op: 0 };
    for (const { action } of state.verified) counts[action] += 1;
    const receipt = Object.freeze({
      binding: draft,
      counts: Object.freeze(counts),
      objects: state.verified,
    });
    return Object.freeze({ ...state, receipt });
  }

  const index = state.plan.findIndex(({ key }) => key === event.key);
  const operation = state.plan[index];
  if (!operation || index > state.verified.length) throw new Error('out of order');
  const previous = state.verified[index];
  if (event.type === 'begin_write') {
    if (operation.action === 'no_op') throw new Error('no-op cannot start a write');
    if (!Number.isSafeInteger(event.atMs) || event.atMs < 0) throw new Error('invalid time');
    const started = previous ? previous.startedAtMs : state.awaitingReadbackSinceMs;
    if (started !== null) {
      if (started === event.atMs) return state;
      throw new Error('conflicting write start');
    }
    if (state.lastWriteAtMs !== null && event.atMs - state.lastWriteAtMs < minimumWriteIntervalMs) {
      throw new Error('write is paced');
    }
    return Object.freeze({
      ...state,
      awaitingReadbackSinceMs: event.atMs,
      lastWriteAtMs: event.atMs,
    });
  }

  const seen = event.observation;
  if (
    !seen ||
    !seen.id ||
    seen.key !== operation.key ||
    seen.digest !== operation.digest ||
    (operation.action !== 'create' && operation.id !== seen.id) ||
    (previous && previous.id !== seen.id)
  ) {
    throw new Error('readback mismatch');
  }
  if (previous) return state;
  if (operation.action !== 'no_op' && state.awaitingReadbackSinceMs === null) {
    throw new Error('write has not started');
  }
  if (state.verified.some(({ id }) => id === seen.id)) throw new Error('duplicate object identity');
  const verified = Object.freeze({
    key: seen.key,
    id: seen.id,
    digest: seen.digest,
    action: operation.action,
    startedAtMs: state.awaitingReadbackSinceMs,
  });
  return Object.freeze({
    ...state,
    awaitingReadbackSinceMs: null,
    verified: Object.freeze([...state.verified, verified]),
  });
}

function inMemoryProject(initial: readonly Observation[] = []) {
  const objects = new Map(initial.map((object) => [object.key, object]));
  return {
    apply: vi.fn((object: Observation) => {
      objects.set(object.key, object);
    }),
    readBack: (key: ObjectKey) => objects.get(key) ?? null,
  };
}

const label = { key: 'label:fixture', id: 'fixture-label-1', digest: 'label-v1' } as const;
const issue = { key: 'issue:fixture', id: 'fixture-issue-2', digest: 'issue-v2' } as const;
const edge = { key: 'blocked_by:fixture', id: 'fixture-edge-3', digest: 'edge-v1' } as const;
const view = { key: 'view:fixture', id: 'fixture-view-4', digest: 'view-v1' } as const;
const createLabel = { key: label.key, digest: label.digest, action: 'create' } as const;
const updateIssue = { ...issue, action: 'update' } as const;
const createEdge = { key: edge.key, digest: edge.digest, action: 'create' } as const;
const keepView = { ...view, action: 'no_op' } as const;

const finalize = { type: 'finalize', binding } as const;
const begin = (key: ObjectKey, atMs: number) =>
  ({ type: 'begin_write', binding, key, atMs }) as const;
const readBack = (key: ObjectKey, observation: Observation | null) =>
  ({ type: 'read_back', binding, key, observation }) as const;

describe('offline write receipt reference model', () => {
  it('counts the approved diff only after exact create, no-op, update and edge readbacks', () => {
    const project = inMemoryProject([{ ...issue, digest: 'issue-v1' }, view]);
    let state = createState([createLabel, keepView, updateIssue, createEdge]);
    const apply = (object: Observation, atMs: number) => {
      state = advance(state, begin(object.key, atMs));
      project.apply(object);
      state = advance(state, readBack(object.key, project.readBack(object.key)));
    };

    apply(label, 0);
    expect(() => advance(state, begin(issue.key, 25))).toThrow('out of order');
    expect(() => advance(state, begin(view.key, 25))).toThrow('no-op');
    state = advance(state, readBack(view.key, project.readBack(view.key)));
    expect(() => advance(state, begin(issue.key, 24))).toThrow('write is paced');
    apply(issue, 25);
    expect(() => advance(state, finalize)).toThrow('incomplete readback');
    apply(edge, 50);

    expect(state.receipt).toBeNull();
    const completed = advance(state, finalize);
    expect(completed.receipt).toMatchObject({
      binding,
      counts: { create: 2, update: 1, no_op: 1 },
    });
    expect(completed.receipt?.objects.map(({ id }) => id)).toEqual([
      label.id,
      view.id,
      issue.id,
      edge.id,
    ]);
    expect(project.apply.mock.calls.map(([object]) => object.key)).toEqual([
      label.key,
      issue.key,
      edge.key,
    ]);
    expect(advance(completed, finalize)).toBe(completed);
  });

  it('reconciles a lost response by readback and dispatches only the first write start', () => {
    const project = inMemoryProject();
    const planned = createState([createLabel, createEdge]);
    expect(() => advance(planned, readBack(label.key, label))).toThrow('write has not started');
    const event = begin(label.key, 10);
    const write = (state: State) => {
      const next = advance(state, event);
      if (next !== state) project.apply(label);
      return next;
    };

    const pending = write(planned);
    expect(() => advance(pending, begin(label.key, 35))).toThrow('conflicting write start');
    expect(() => advance(pending, begin(edge.key, 35))).toThrow('out of order');
    expect(() => advance(pending, finalize)).toThrow('incomplete readback');
    expect(write(pending)).toBe(pending);

    const observation = readBack(label.key, project.readBack(label.key));
    const verified = advance(pending, observation);
    expect(write(verified)).toBe(verified);
    expect(advance(verified, observation)).toBe(verified);
    expect(verified.verified).toHaveLength(1);
    expect(project.apply).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['different key', { ...issue, key: label.key }],
    ['different content', { ...issue, digest: 'issue-v1' }],
    ['different object ID', { ...issue, id: 'different-fixture-issue' }],
    ['missing object', null],
  ] as const)('blocks finalization after observing %s', (_reason, observation) => {
    const pending = advance(createState([updateIssue]), begin(issue.key, 0));
    expect(() => advance(pending, readBack(issue.key, observation))).toThrow('readback mismatch');
    expect(pending.verified).toHaveLength(0);
    expect(() => advance(pending, finalize)).toThrow('incomplete readback');
    const verified = advance(pending, readBack(issue.key, issue));
    expect(advance(verified, finalize).receipt?.counts.update).toBe(1);
  });

  it.each([
    ['repository', { ...binding, repository: 'other-repository' }],
    ['session', { ...binding, session: 'other-session' }],
    ['version', { ...binding, version: 4 }],
    ['digest', { ...binding, digest: 'different-digest' }],
  ] as const)('rejects a mismatched %s at each transition', (_field, wrongBinding) => {
    const state = createState([createLabel]);
    expect(() => advance(state, { ...begin(label.key, 0), binding: wrongBinding })).toThrow(
      'draft binding mismatch',
    );
    const pending = advance(state, begin(label.key, 0));
    expect(() =>
      advance(pending, { ...readBack(label.key, label), binding: wrongBinding }),
    ).toThrow('draft binding mismatch');
    const verified = advance(pending, readBack(label.key, label));
    expect(() => advance(verified, { ...finalize, binding: wrongBinding })).toThrow(
      'draft binding mismatch',
    );
  });

  it('requires an observed ID for a create', () => {
    const pending = advance(createState([createLabel]), begin(label.key, 0));
    expect(() => advance(pending, readBack(label.key, { ...label, id: '' }))).toThrow(
      'readback mismatch',
    );
    expect(() => advance(pending, finalize)).toThrow('incomplete readback');
  });

  it('rejects duplicate planned keys and duplicate observed identities', () => {
    expect(() => createState([createLabel, createLabel])).toThrow('duplicate key');
    const first = advance(createState([createLabel, createEdge]), begin(label.key, 0));
    const verified = advance(first, readBack(label.key, label));
    const second = advance(verified, begin(edge.key, 25));
    expect(() => advance(second, readBack(edge.key, { ...edge, id: label.id }))).toThrow(
      'duplicate object identity',
    );
    expect(() => advance(second, finalize)).toThrow('incomplete readback');
  });

  it.each([view.key, 'field_option:fixture'] as const)('preserves an existing %s', (key) => {
    expect(() => createState([{ ...view, key, action: 'update' }])).toThrow('must be preserved');
  });

  it('rejects an empty plan', () => {
    expect(() => createState([])).toThrow('empty plan');
  });
});
