import { describe, expect, it } from 'vitest';
import { findBrowserSupportRemovalImpact } from '../src/browser-support-removal-impact.js';
import type { BrowserTarget } from '../src/browser-support-check.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'rev',
  path,
  line,
});
const a = { browser: 'alpha', version: '1' };
const b = { browser: 'beta', version: '2' };
const usage = (id: string, path = 'src/a.css') => ({
  id,
  feature: 'css.grid',
  source: source(path, 4),
});
const table = (
  revision: string,
  rows: Array<{
    target: BrowserTarget;
    support: 'supported' | 'unsupported' | 'partial' | 'unknown';
  }>,
) => ({
  revision,
  entries: rows.map(({ target, support }) => ({ feature: 'css.grid', ...target, support })),
});
const run = (input: unknown) => findBrowserSupportRemovalImpact(input as never);

describe('browser support removal impact', () => {
  it('reports every source usage for a newly targeted unsupported cell', () => {
    const result = run({
      before: { complete: true, usages: [usage('one'), usage('two', 'src/b.css')] },
      after: { complete: true, usages: [usage('one'), usage('two', 'src/b.css')] },
      beforeTargets: [a],
      afterTargets: [a, b],
      beforeTable: table('old', [{ target: a, support: 'supported' }]),
      afterTable: table('new', [
        { target: a, support: 'supported' },
        { target: b, support: 'unsupported' },
      ]),
    });
    expect(result.newTargets).toEqual([b]);
    expect(result.newlyLostSupport.map((x) => [x.id, x.cause])).toEqual([
      ['one', 'new-target'],
      ['two', 'new-target'],
    ]);
  });

  it('attributes a shared target loss to a table revision', () => {
    const result = run({
      before: { complete: true, usages: [usage('one')] },
      after: { complete: true, usages: [usage('one')] },
      beforeTargets: [a],
      afterTargets: [a],
      beforeTable: table('old', [{ target: a, support: 'supported' }]),
      afterTable: table('new', [{ target: a, support: 'unsupported' }]),
    });
    expect(result.newlyLostSupport[0]).toMatchObject({
      id: 'one',
      cause: 'table-revision',
      target: a,
    });
    expect(result.provenance).toMatchObject({
      beforeTableRevision: 'old',
      afterTableRevision: 'new',
    });
  });

  it('ignores removed targets and deduplicates reordered inventories', () => {
    const input = {
      before: { complete: true, usages: [usage('one')] },
      after: { complete: true, usages: [usage('one')] },
      beforeTargets: [a, b, a],
      afterTargets: [a, a],
      beforeTable: table('same', [
        { target: a, support: 'supported' },
        { target: b, support: 'unsupported' },
      ]),
      afterTable: table('same', [
        { target: a, support: 'supported' },
        { target: b, support: 'unsupported' },
      ]),
    };
    expect(run(input).newTargets).toEqual([]);
    expect(run({ ...input, beforeTargets: [b, a], afterTargets: [a] }).newlyLostSupport).toEqual(
      [],
    );
  });

  it('classifies simultaneous target and table changes independently and keeps unknown cells unknown', () => {
    const result = run({
      before: { complete: true, usages: [usage('one')] },
      after: { complete: true, usages: [usage('one')] },
      beforeTargets: [a],
      afterTargets: [b, a],
      beforeTable: table('old', [{ target: a, support: 'supported' }]),
      afterTable: table('new', [
        { target: a, support: 'unsupported' },
        { target: b, support: 'unsupported' },
      ]),
    });
    expect(result.newlyLostSupport.map((x) => [x.target, x.cause])).toEqual([
      [b, 'new-target'],
      [a, 'table-revision'],
    ]);
    expect(result.unknown).toEqual([]);
  });

  it('retains flagged support as partial and missing cells as unknown', () => {
    const result = run({
      before: { complete: true, usages: [usage('one')] },
      after: { complete: true, usages: [usage('one')] },
      beforeTargets: [a],
      afterTargets: [a, b],
      beforeTable: {
        revision: 'old',
        entries: [{ feature: 'css.grid', ...a, support: 'supported' }],
      },
      afterTable: {
        revision: 'new',
        entries: [{ feature: 'css.grid', ...a, support: 'supported', flags: ['flagged'] }],
      },
    });
    expect(result.partial[0]).toMatchObject({ status: 'partial', reason: 'support-flags' });
    expect(result.unknown[0]).toMatchObject({ target: b, reason: 'missing-entry' });
    expect(result.newlyLostSupport).toEqual([]);
  });
});
