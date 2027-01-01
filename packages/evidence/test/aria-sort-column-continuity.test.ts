import { describe, expect, it } from 'vitest';
import {
  inspectAriaSortColumnContinuity,
  type AriaSortColumnContinuityHeader,
} from '../src/aria-sort-column-continuity.js';

const mapping = { version: 'wcag-2026.1', continuity: ['1.3.1', '4.1.2'] };
const header = (
  id: string,
  role: AriaSortColumnContinuityHeader['role'],
  ownsColumns: string[],
  sort: AriaSortColumnContinuityHeader['sort'] = 'none',
  extra: Partial<AriaSortColumnContinuityHeader> = {},
): AriaSortColumnContinuityHeader => ({
  id,
  role,
  ownsColumns,
  ownershipComplete: true,
  sort,
  location: { path: 'src/table.tsx', line: id === 'h1' ? 4 : 8, column: 3 },
  ...extra,
});
const pair = (
  id: string,
  beforeHeaders: AriaSortColumnContinuityHeader[],
  afterHeaders: AriaSortColumnContinuityHeader[],
  role: 'table' | 'grid' = 'table',
) => ({ id, role, beforeHeaders, afterHeaders });
const inspect = (pairs: ReturnType<typeof pair>[]) =>
  inspectAriaSortColumnContinuity({ mapping, pairs });

describe('ARIA sort column continuity', () => {
  it('reports a retained marker when its stable header identity changes logical column', () => {
    const result = inspect([
      pair(
        'orders',
        [header('h1', 'columnheader', ['name'], 'ascending')],
        [header('h1', 'columnheader', ['date'], 'ascending')],
      ),
    ]);
    expect(result.observations).toMatchObject([
      {
        code: 'aria_sort_marker_column_changed',
        pair: 'orders',
        header: 'h1',
        beforeColumn: 'name',
        afterColumn: 'date',
        location: { path: 'src/table.tsx', line: 4, column: 3 },
        wcag: ['1.3.1', '4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('accepts a correctly moved marker and ignores direction-only changes', () => {
    const result = inspect([
      pair(
        'moved',
        [
          header('h1', 'columnheader', ['name'], 'ascending'),
          header('h2', 'columnheader', ['date']),
        ],
        [
          header('h1', 'columnheader', ['date']),
          header('h2', 'columnheader', ['name'], 'ascending'),
        ],
      ),
      pair(
        'direction',
        [header('h1', 'columnheader', ['name'], 'ascending')],
        [header('h1', 'columnheader', ['name'], 'descending')],
      ),
    ]);
    expect(result.observations).toEqual([]);
    expect(result.results.map((item) => item.status)).toEqual(['matching', 'matching']);
  });

  it('ignores row headers and scopes reused header IDs to their own grids', () => {
    const result = inspect([
      pair(
        'first-grid',
        [header('same', 'columnheader', ['a'], 'ascending')],
        [header('same', 'columnheader', ['b'], 'ascending')],
        'grid',
      ),
      pair(
        'second-grid',
        [header('same', 'rowheader', ['row-a'], 'ascending')],
        [header('same', 'rowheader', ['row-b'], 'ascending')],
        'grid',
      ),
    ]);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({ pair: 'first-grid', header: 'same' });
  });

  it('keeps spanning and incomplete ownership unknown without reporting', () => {
    const result = inspect([
      pair(
        'spanning',
        [header('h1', 'columnheader', ['a'], 'ascending')],
        [header('h1', 'columnheader', ['a', 'b'], 'ascending')],
      ),
      pair(
        'incomplete',
        [header('h1', 'columnheader', ['a'], 'ascending')],
        [header('h1', 'columnheader', [], 'ascending', { ownershipComplete: false })],
      ),
    ]);
    expect(result.observations).toEqual([]);
    expect(result.results.map((item) => [item.pair, item.status, item.reason])).toEqual([
      ['incomplete', 'unknown', 'incomplete_ownership'],
      ['spanning', 'unknown', 'ambiguous_ownership'],
    ]);
  });

  it('rejects malformed identities and resource limit overflow', () => {
    const valid = pair(
      'orders',
      [header('h1', 'columnheader', ['name'], 'ascending')],
      [header('h1', 'columnheader', ['date'], 'ascending')],
    );
    expect(() =>
      inspect([
        { ...valid, afterHeaders: [header('h1', 'columnheader', ['date'], 'wat' as 'none')] },
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspect(Array.from({ length: 201 }, (_, index) => ({ ...valid, id: `p${index}` }))),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspect([
        {
          ...valid,
          afterHeaders: Array.from({ length: 1001 }, (_, index) =>
            header(`h${index}`, 'columnheader', [`c${index}`]),
          ),
        },
      ]),
    ).toThrow('invalid normalized input');
  });
});
