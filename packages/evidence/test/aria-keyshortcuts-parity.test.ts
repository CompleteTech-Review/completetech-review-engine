import { describe, expect, it } from 'vitest';
import { compareAriaKeyshortcutsParity } from '../src/aria-keyshortcuts-parity.js';

const declaration = (chord: string, line: number) => ({
  chord,
  location: { path: 'src/page.tsx', line, column: 3 },
});
const control = (
  documentId: string,
  controlId: string,
  declarations: ReturnType<typeof declaration>[],
  bindings: string[],
  options: { bindingsComplete?: boolean; dynamicHandler?: boolean } = {},
) => ({
  documentId,
  controlId,
  declarations,
  bindings,
  bindingsComplete: options.bindingsComplete ?? true,
  dynamicHandler: options.dynamicHandler ?? false,
});
const snapshot = (...controls: ReturnType<typeof control>[]) => ({ complete: true, controls });

describe('ARIA keyshortcuts parity', () => {
  it('reports a retained declaration whose established binding disappears, with scoped identity and location', () => {
    const result = compareAriaKeyshortcutsParity(
      snapshot(control('doc-a', 'save', [declaration('Control+K', 4)], ['Control+K'])),
      snapshot(control('doc-a', 'save', [declaration('Control+K', 8)], [])),
    );
    expect(result).toMatchObject({
      status: 'complete',
      findings: [
        {
          documentId: 'doc-a',
          controlId: 'save',
          chord: 'Control+K',
          location: { path: 'src/page.tsx', line: 8, column: 3 },
          code: 'declared-shortcut-unbound',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('scopes identical chords by control and deduplicates repeated declaration and binding chords', () => {
    const result = compareAriaKeyshortcutsParity(
      snapshot(
        control('doc-a', 'one', [declaration('Alt+S', 2)], ['Alt+S', 'Alt+S']),
        control('doc-a', 'two', [declaration('Alt+S', 3)], ['Alt+S']),
      ),
      snapshot(
        control('doc-a', 'one', [declaration('Alt+S', 7), declaration('Alt+S', 6)], []),
        control('doc-a', 'two', [declaration('Alt+S', 9)], ['Alt+S']),
      ),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ controlId: 'one', location: { line: 6 } });
  });

  it('reports only the disappeared alternative and ignores removed declarations', () => {
    const result = compareAriaKeyshortcutsParity(
      snapshot(
        control(
          'doc-a',
          'actions',
          [declaration('Control+K', 1), declaration('Alt+K', 2)],
          ['Control+K', 'Alt+K'],
        ),
      ),
      snapshot(control('doc-a', 'actions', [declaration('Control+K', 5)], [])),
    );
    expect(result.findings.map(({ chord }) => chord)).toEqual(['Control+K']);
  });

  it('normalizes modifier order and leaves unchanged unsupported shortcut tokens alone', () => {
    const result = compareAriaKeyshortcutsParity(
      snapshot(
        control('doc-a', 'edit', [declaration('Shift+Control+Q', 1)], ['Control+Shift+Q']),
        control('doc-a', 'odd', [declaration('Platform+X', 2)], ['Platform+X']),
      ),
      snapshot(
        control('doc-a', 'edit', [declaration('Control+Shift+Q', 5)], ['Shift+Control+Q']),
        control('doc-a', 'odd', [declaration('Platform+X', 6)], ['Platform+X']),
      ),
    );
    expect(result.findings).toEqual([]);
  });

  it('keeps dynamic handlers and incomplete binding inventories inconclusive', () => {
    const result = compareAriaKeyshortcutsParity(
      snapshot(
        control('doc-a', 'dynamic', [declaration('Control+D', 1)], ['Control+D']),
        control('doc-a', 'partial', [declaration('Control+P', 2)], ['Control+P']),
      ),
      snapshot(
        control('doc-a', 'dynamic', [declaration('Control+D', 5)], [], { dynamicHandler: true }),
        control('doc-a', 'partial', [declaration('Control+P', 6)], [], { bindingsComplete: false }),
      ),
    );
    expect(result).toMatchObject({ status: 'inconclusive', findings: [], inconclusiveControls: 2 });
  });

  it('requires complete snapshots and an earlier established binding', () => {
    expect(
      compareAriaKeyshortcutsParity(
        snapshot(control('doc-a', 'new', [], [])),
        snapshot(control('doc-a', 'new', [declaration('Control+N', 8)], [])),
      ).findings,
    ).toEqual([]);
    expect(
      compareAriaKeyshortcutsParity({ complete: false, controls: [] }, snapshot()).status,
    ).toBe('inconclusive');
  });
});
