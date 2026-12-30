import { describe, expect, it } from 'vitest';
import { compareJourneyHistoryReturnDrift } from '../src/journey-history-return-drift.js';

const transition = (sourceState: string, action: string, destinationState: string) => ({
  flowId: 'settings',
  sourceState,
  action,
  destinationState,
});
const path = (entryId: string, entryState: string, childState = 'editor', backAction = 'back') => ({
  flowId: 'settings',
  entryId,
  entryState,
  childState,
  backAction,
});
const graph = (...transitions: ReturnType<typeof transition>[]) => ({
  complete: true,
  transitions,
});
const compare = (before: unknown, after: unknown, paths: unknown, pathsComplete = true) =>
  compareJourneyHistoryReturnDrift({
    before: before as never,
    after: after as never,
    paths: paths as never,
    pathsComplete,
  });

describe('journey history return drift', () => {
  it('reports a shared editor returning to the wrong originating list with a stable witness', () => {
    const paths = [path('alpha-entry', 'alpha-list'), path('beta-entry', 'beta-list')];
    const before = graph(
      transition('editor', 'back', 'alpha-list'),
      transition('editor', 'back', 'beta-list'),
    );
    const after = graph(transition('editor', 'back', 'alpha-list'));
    const result = compare(before, after, paths);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'lost-return-round-trip',
        flowId: 'settings',
        entryId: 'beta-entry',
        entryState: 'beta-list',
        childState: 'editor',
        backAction: 'back',
        afterDestination: 'alpha-list',
        witness: 'settings/beta-entry/editor/back',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(compare(before, after, paths)).toEqual(result);
  });

  it('accepts another valid return route for the same originating state', () => {
    const p = [path('alpha-entry', 'alpha-list')];
    expect(
      compare(
        graph(transition('editor', 'back', 'alpha-list')),
        graph(
          transition('editor', 'back', 'alpha-list'),
          transition('editor', 'cancel', 'alpha-list'),
        ),
        p,
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not report a round trip that was already failing before', () => {
    const p = [path('alpha-entry', 'alpha-list')];
    expect(
      compare(
        graph(transition('editor', 'back', 'home')),
        graph(transition('editor', 'back', 'home')),
        p,
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores unrelated terminal changes', () => {
    const p = [path('alpha-entry', 'alpha-list')];
    expect(
      compare(
        graph(transition('editor', 'back', 'alpha-list'), transition('done', 'finish', 'receipt')),
        graph(transition('editor', 'back', 'alpha-list'), transition('done', 'finish', 'summary')),
        p,
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for incomplete transition or path inventories', () => {
    const p = [path('alpha-entry', 'alpha-list')];
    const before = graph(transition('editor', 'back', 'alpha-list'));
    expect(compare(before, { ...before, complete: false }, p).status).toBe('inconclusive');
    expect(compare(before, before, p, false).status).toBe('inconclusive');
  });
});
