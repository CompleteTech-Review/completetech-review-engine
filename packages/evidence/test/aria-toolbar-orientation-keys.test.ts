import { describe, expect, it } from 'vitest';
import {
  compareAriaToolbarOrientationKeys,
  type AriaToolbarKeyNode,
  type AriaToolbarNode,
} from '../src/aria-toolbar-orientation-keys.js';

const toolbar = (id: string, treeScope = 'root', orientation?: 'horizontal' | 'vertical') =>
  ({
    kind: 'toolbar',
    id,
    treeScope,
    ...(orientation === undefined ? {} : { orientation }),
    location: { path: 'src/view.tsx', line: 1 },
  }) satisfies AriaToolbarNode;
const key = (
  toolbarId: string,
  keys: readonly string[],
  options: Partial<AriaToolbarKeyNode> = {},
) =>
  ({
    kind: 'key-binding',
    toolbarId,
    treeScope: 'root',
    keys,
    location: { path: 'src/view.tsx', line: 2 },
    ...options,
  }) satisfies AriaToolbarKeyNode;
const snapshot = (
  id: string,
  nodes: readonly (AriaToolbarNode | AriaToolbarKeyNode)[],
  options: { complete?: boolean; dynamicContent?: boolean } = {},
) => ({
  id,
  complete: options.complete ?? true,
  dynamicContent: options.dynamicContent ?? false,
  nodes,
});
const mapping = { version: 'wcag-2026.1', orientationKeyMismatch: ['2.1.1'] };
const compare = (
  before: readonly ReturnType<typeof snapshot>[],
  after: readonly ReturnType<typeof snapshot>[],
) => compareAriaToolbarOrientationKeys({ mapping, before, after });

describe('ARIA toolbar orientation and explicit directional keys', () => {
  it('reports a retained toolbar whose changed orientation still has only its old axis', () => {
    const result = compare(
      [snapshot('doc', [toolbar('tools'), key('tools', ['ArrowLeft', 'ArrowRight'])])],
      [
        snapshot('doc', [
          toolbar('tools', 'root', 'vertical'),
          key('tools', ['ArrowLeft', 'ArrowRight']),
        ]),
      ],
    );
    expect(result.results).toMatchObject([
      { status: 'discrepancy', beforeOrientation: 'horizontal', afterOrientation: 'vertical' },
    ]);
    expect(result.observations[0]).toMatchObject({
      code: 'toolbar_orientation_key_axis_mismatch',
      wcag: ['2.1.1'],
      evidenceLevel: 'static_tool',
    });
  });

  it('accepts paired edits and support for both axes, including vertical to horizontal', () => {
    expect(
      compare(
        [snapshot('doc', [toolbar('tools'), key('tools', ['ArrowLeft', 'ArrowRight'])])],
        [
          snapshot('doc', [
            toolbar('tools', 'root', 'vertical'),
            key('tools', ['ArrowUp', 'ArrowDown']),
          ]),
        ],
      ).observations,
    ).toEqual([]);
    expect(
      compare(
        [
          snapshot('doc', [
            toolbar('tools', 'root', 'vertical'),
            key('tools', ['ArrowUp', 'ArrowDown']),
          ]),
        ],
        [
          snapshot('doc', [
            toolbar('tools'),
            key('tools', ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']),
          ]),
        ],
      ).observations,
    ).toEqual([]);
  });

  it('requires both members of the new axis pair and treats dynamic handlers as unknown', () => {
    const missing = compare(
      [snapshot('doc', [toolbar('tools'), key('tools', ['ArrowLeft', 'ArrowRight'])])],
      [
        snapshot('doc', [
          toolbar('tools', 'root', 'vertical'),
          key('tools', ['ArrowLeft', 'ArrowRight', 'ArrowDown']),
        ]),
      ],
    );
    expect(missing.results[0]?.status).toBe('discrepancy');
    expect(
      compare(
        [snapshot('doc', [toolbar('tools'), key('tools', ['ArrowLeft', 'ArrowRight'])])],
        [
          snapshot('doc', [
            toolbar('tools', 'root', 'vertical'),
            key('tools', ['ArrowLeft', 'ArrowRight'], { dynamicHandler: true }),
          ]),
        ],
      ).results[0]?.status,
    ).toBe('unknown');
  });

  it('ignores empty inventories and keeps nested composite bindings separate', () => {
    const result = compare(
      [
        snapshot('doc', [
          toolbar('outer'),
          toolbar('inner'),
          key('outer', ['ArrowLeft', 'ArrowRight']),
          key('inner', ['ArrowUp', 'ArrowDown']),
        ]),
      ],
      [
        snapshot('doc', [
          toolbar('outer', 'root', 'vertical'),
          toolbar('inner'),
          key('outer', ['ArrowLeft', 'ArrowRight']),
          key('inner', ['ArrowUp', 'ArrowDown']),
        ]),
      ],
    );
    expect(result.results.map((item) => item.status)).toEqual(['discrepancy', 'unchanged']);
    expect(
      compare(
        [snapshot('empty', [toolbar('empty')])],
        [snapshot('empty', [toolbar('empty', 'root', 'vertical')])],
      ).observations,
    ).toEqual([]);
  });

  it('matches by document and tree scope and leaves duplicate local IDs uncertain', () => {
    const result = compare(
      [
        snapshot('doc', [
          toolbar('same', 'one'),
          key('same', ['ArrowLeft', 'ArrowRight'], { treeScope: 'one' }),
          toolbar('same', 'two'),
          key('same', ['ArrowUp', 'ArrowDown'], { treeScope: 'two' }),
        ]),
      ],
      [
        snapshot('doc', [
          toolbar('same', 'one', 'vertical'),
          key('same', ['ArrowLeft', 'ArrowRight'], { treeScope: 'one' }),
          toolbar('same', 'two'),
          key('same', ['ArrowUp', 'ArrowDown'], { treeScope: 'two' }),
        ]),
      ],
    );
    expect(result.results.map((item) => item.status)).toEqual(['discrepancy', 'unchanged']);
    expect(
      compare(
        [
          snapshot('doc', [
            toolbar('same'),
            toolbar('same'),
            key('same', ['ArrowLeft', 'ArrowRight']),
          ]),
        ],
        [
          snapshot('doc', [
            toolbar('same', 'root', 'vertical'),
            key('same', ['ArrowLeft', 'ArrowRight']),
          ]),
        ],
      ).results[0]?.status,
    ).toBe('unknown');
  });

  it('validates bounded complete inventories and supplied mappings', () => {
    expect(
      compare(
        [snapshot('doc', [toolbar('x')], { complete: false })],
        [snapshot('doc', [toolbar('x', 'root', 'vertical')])],
      ).results[0]?.status,
    ).toBe('unknown');
    expect(() => compare([snapshot('doc', [])], [snapshot('doc', [])])).not.toThrow();
    expect(() =>
      compareAriaToolbarOrientationKeys({
        mapping: { version: 'v', orientationKeyMismatch: ['not-a-criterion'] },
        before: [],
        after: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
