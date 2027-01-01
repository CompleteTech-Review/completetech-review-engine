import { describe, expect, it } from 'vitest';
import {
  compareGherkinOutlineFilterCoverage as compare,
  type GherkinFilterCoverageRow,
} from '../src/gherkin-outline-filter-coverage.js';

const ref = { kind: 'project_requirement' as const, identifier: 'acme/spec/REQ-1' };
const target = { ...ref, source: 'manifest' };
const row = (
  id: string,
  overrides: Partial<GherkinFilterCoverageRow> = {},
): GherkinFilterCoverageRow => ({
  id,
  path: 'features/a.feature',
  outlineLine: 3,
  rowLine: 8,
  scenario: 'same label',
  effectiveTags: ['@smoke'],
  references: [ref],
  ...overrides,
});
const snap = (...rows: GherkinFilterCoverageRow[]) => ({ rows, complete: true });
const run = (
  before: ReturnType<typeof snap>,
  after: ReturnType<typeof snap>,
  include = ['smoke'],
  exclude: string[] = [],
) =>
  compare({
    before,
    after,
    matcher: { include, exclude },
    authorizedTargets: [target],
    inventoryComplete: true,
  });

describe('Gherkin outline filtered requirement coverage', () => {
  it('reports retained requirements losing their last selected row with stable attribution and tag delta', () => {
    const result = run(
      snap(row('r1')),
      snap(
        row('r1', { effectiveTags: ['nightly'] }),
        row('r2', {
          path: 'features/b.feature',
          outlineLine: 20,
          rowLine: 25,
          effectiveTags: ['nightly'],
        }),
      ),
    );
    expect(result.losses).toMatchObject([
      {
        outcome: 'selection_lost',
        identifier: ref.identifier,
        beforeRows: [{ id: 'r1' }],
        afterRows: [{ id: 'r1' }, { id: 'r2' }],
        changedTags: [{ id: 'r1', before: ['smoke'], after: ['nightly'] }],
        source: 'manifest',
      },
    ]);
  });
  it('exclusion takes precedence, and a second qualifying outline retains coverage', () => {
    expect(
      run(
        snap(row('r1')),
        snap(row('r1', { effectiveTags: ['smoke', 'skip'] })),
        ['smoke'],
        ['skip'],
      ).losses,
    ).toHaveLength(1);
    const result = run(
      snap(row('r1')),
      snap(
        row('r1', { effectiveTags: ['nightly'] }),
        row('r2', {
          path: 'features/b.feature',
          outlineLine: 20,
          rowLine: 25,
          effectiveTags: ['smoke'],
        }),
      ),
    );
    expect(result.losses).toEqual([]);
  });
  it('distinguishes deleted rows and reports unknown effective tags', () => {
    const result = run(snap(row('r1')), snap(row('r2', { effectiveTags: null, references: [] })));
    expect(result.losses[0]?.outcome).toBe('rows_deleted');
    expect(result.unknownEffectiveTags).toMatchObject([{ id: 'r2', path: 'features/a.feature' }]);
  });
  it('uses exact and trailing-star matching and is deterministic under permutations', () => {
    const a = row('a', { effectiveTags: ['slowly'] });
    const b = row('b', { effectiveTags: ['slow'] });
    expect(run(snap(a, b), snap(a, b), ['slow*']).selected.before).toBe(2);
    const left = run(
      snap(a, b),
      snap(row('a', { effectiveTags: ['other'] }), row('b', { effectiveTags: ['other'] })),
      ['slow*'],
    );
    const right = run(
      snap(b, a),
      snap(row('b', { effectiveTags: ['other'] }), row('a', { effectiveTags: ['other'] })),
      ['slow*'],
    );
    expect(left).toEqual(right);
  });
  it('does not conflate identical scenario labels in different features', () => {
    const result = run(
      snap(row('a', { path: 'features/a.feature' }), row('b', { path: 'features/b.feature' })),
      snap(
        row('a', { path: 'features/a.feature', effectiveTags: ['other'] }),
        row('b', { path: 'features/b.feature', effectiveTags: ['smoke'] }),
      ),
    );
    expect(result.losses).toHaveLength(0);
  });
  it('fails closed on malformed tags, duplicate row IDs, and over-limit rows', () => {
    expect(() => run(snap(row('x', { effectiveTags: ['bad tag'] })), snap(row('x')))).toThrow();
    expect(() => run(snap(row('x'), row('x')), snap(row('x')))).toThrow();
    const excessive = Array.from({ length: 10_001 }, (_, i) => row(`r${i}`));
    expect(() => run(snap(...excessive), snap())).toThrow();
  });
  it('fails closed for incomplete inputs and does not claim coverage loss', () => {
    const result = compare({
      before: { ...snap(row('x')), complete: false },
      after: snap(),
      matcher: { include: [], exclude: [] },
      authorizedTargets: [target],
      inventoryComplete: true,
    });
    expect(result.status).toBe('inconclusive');
    expect(result.losses).toEqual([]);
    const unknownInventory = compare({
      before: snap(row('x')),
      after: snap(),
      matcher: { include: [], exclude: [] },
      authorizedTargets: [target],
      inventoryComplete: false,
    });
    expect(unknownInventory.status).toBe('inconclusive');
    expect(unknownInventory.losses).toEqual([]);
  });
});
