import { describe, expect, it } from 'vitest';
import { compareIcuSelectorKindDrift } from '../src/icu-selector-kind-drift.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const loc = (file: string, line: number) => ({ file, line, column: 1 });
const obs = (
  args: NonNullable<FormatJsMessageObservation['arguments']>,
  file = 'en.json',
): FormatJsMessageObservation => ({
  id: 'notice',
  location: loc(file, 3),
  status: 'parsed',
  arguments: args,
});
const selector = (name: string, kind: 'plural' | 'selectordinal', labels = ['one', 'other']) => ({
  name,
  kind,
  branches: labels.map((selector) => ({ selector, arguments: [] })),
});
const run = (source: FormatJsMessageObservation, target: FormatJsMessageObservation) =>
  compareIcuSelectorKindDrift({
    targetLocale: 'fr-FR',
    source: [source],
    target: [target],
    requiredMessageIds: ['notice'],
    sourceComplete: true,
    targetComplete: true,
  });

describe('ICU selector kind drift', () => {
  it('reports cardinal to ordinal and ordinal to cardinal changes with locations and evidence', () => {
    for (const [sourceKind, targetKind] of [
      ['plural', 'selectordinal'],
      ['selectordinal', 'plural'],
    ] as const) {
      const result = run(
        obs([selector('count', sourceKind)]),
        obs([selector('count', targetKind)], 'fr.json'),
      );
      expect(result).toMatchObject({ status: 'checked', evidenceLevel: 'static_tool' });
      expect(result.diagnostics).toEqual([
        {
          code: 'selector-kind-changed',
          messageId: 'notice',
          sourceLocation: loc('en.json', 3),
          targetLocation: loc('fr.json', 3),
          argument: 'count',
          branchPath: [],
          sourceKind,
          targetKind,
        },
      ]);
    }
  });

  it('matches enclosing branch paths, ignores ordering, and does not let an outside argument compensate', () => {
    const make = (kind: 'plural' | 'selectordinal') =>
      obs([
        selector('unrelated', 'plural'),
        {
          name: 'mode',
          kind: 'select',
          branches: [
            { selector: 'active', arguments: [selector('count', kind)] },
            { selector: 'other', arguments: [] },
          ],
        },
        { name: 'spare', kind: 'plural', branches: [{ selector: 'other', arguments: [] }] },
      ]);
    const source = make('plural');
    const target = {
      ...make('selectordinal'),
      arguments: [...(make('selectordinal').arguments ?? [])].reverse(),
    };
    const result = run(source, target);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      argument: 'count',
      branchPath: ['mode', 'active'],
    });
  });

  it('allows reordered selectors and different valid locale category sets', () => {
    const result = run(
      obs([selector('count', 'plural', ['one', 'other'])]),
      obs([selector('count', 'plural', ['few', 'other', 'one'])], 'fr.json'),
    );
    expect(result).toMatchObject({ status: 'checked', diagnostics: [] });
  });

  it('keeps nested changes attached to shared enclosing branches and leaves unchanged selectors clean', () => {
    const nested = (kind: 'plural' | 'selectordinal') =>
      obs([
        {
          name: 'outer',
          kind: 'select',
          branches: [
            { selector: 'a', arguments: [selector('inner', kind)] },
            { selector: 'other', arguments: [] },
          ],
        },
      ]);
    expect(run(nested('plural'), nested('plural')).diagnostics).toEqual([]);
    expect(run(nested('plural'), nested('selectordinal')).diagnostics[0]).toMatchObject({
      argument: 'inner',
      branchPath: ['outer', 'a'],
    });
  });

  it('marks a select with unavailable branches inconclusive, including its nested selectors', () => {
    for (const kind of ['plural', 'selectordinal'] as const) {
      const source = obs([
        {
          name: 'mode',
          kind: 'select',
          branches: [{ selector: 'a', arguments: [selector('count', kind)] }],
        },
      ]);
      const target = obs([{ name: 'mode', kind: 'select' }], 'fr.json');

      const result = run(source, target);

      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'ambiguous-argument',
          reason: 'selector branches unavailable',
        }),
      );
    }
  });

  it('marks repeated selector identities, missing branches, and unsupported observations inconclusive', () => {
    const duplicate = run(
      obs([selector('count', 'plural'), selector('count', 'plural')]),
      obs([selector('count', 'selectordinal')]),
    );
    expect(duplicate.status).toBe('inconclusive');
    expect(duplicate.diagnostics.some((d) => d.code === 'ambiguous-argument')).toBe(true);
    const missing = run(
      obs([{ name: 'count', kind: 'plural' }]),
      obs([selector('count', 'plural')]),
    );
    expect(missing.status).toBe('inconclusive');
    expect(missing.diagnostics[0]?.code).toBe('ambiguous-argument');
    const unsupported = run({ ...obs([]), status: 'unsupported', reason: 'parser-limit' }, obs([]));
    expect(unsupported.status).toBe('inconclusive');
    expect(unsupported.diagnostics[0]?.code).toBe('unsupported-syntax');
  });

  it('returns stable diagnostics for reordered inventories and rejects oversized input', () => {
    const rows = [
      obs([selector('a', 'plural')]),
      { ...obs([selector('b', 'plural')]), id: 'other' },
    ];
    const compareRows = (
      source: FormatJsMessageObservation[],
    ): ReturnType<typeof compareIcuSelectorKindDrift> => {
      const target = source.map((item) =>
        item.arguments === undefined
          ? { id: item.id, location: item.location, status: item.status }
          : {
              ...item,
              arguments: item.arguments.map((arg) =>
                arg.name === 'a' ? selector('a', 'selectordinal') : arg,
              ),
            },
      );
      return compareIcuSelectorKindDrift({
        targetLocale: 'fr-FR',
        source,
        target,
        requiredMessageIds: ['other', 'notice'],
        sourceComplete: true,
        targetComplete: true,
      });
    };
    expect(compareRows(rows)).toEqual(compareRows([...rows].reverse()));
    const huge = 'x'.repeat(1025);
    const bad = obs([selector(huge, 'plural')]);
    expect(() => run(bad, bad)).toThrow('resource limit');
  });
});
