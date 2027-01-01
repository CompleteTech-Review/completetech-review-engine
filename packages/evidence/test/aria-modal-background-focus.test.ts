import { describe, expect, it } from 'vitest';
import {
  ARIA_MODAL_BACKGROUND_FOCUS_VERSION,
  evaluateAriaModalBackgroundFocus,
  type AriaModalBackgroundFocusInput,
  type AriaModalFocusElement,
} from '../src/aria-modal-background-focus.js';

const mapping = {
  version: '2026.1',
  wcag: ['2.4.3', '2.1.2'],
};

const element = (
  id: string,
  parentId: string | null,
  line: number,
  extra: Partial<Omit<AriaModalFocusElement, 'id' | 'parentId' | 'location'>> & {
    path?: string;
    column?: number;
  } = {},
): AriaModalFocusElement => {
  const { path = 'src/dialog.tsx', column, ...rest } = extra;
  return {
    id,
    parentId,
    focusability: 'not_focusable',
    location: column === undefined ? { path, line } : { path, line, column },
    ...rest,
  };
};

const run = (
  overrides: Partial<AriaModalBackgroundFocusInput> & {
    elements: readonly AriaModalFocusElement[];
  },
) =>
  evaluateAriaModalBackgroundFocus({
    documentId: 'doc-1',
    containmentComplete: true,
    mapping,
    ...overrides,
  });

describe('ARIA modal background focus', () => {
  it('flags focusable controls outside an active modal even when aria-modal is true', () => {
    const result = run({
      activeModalId: 'modal',
      elements: [
        element('app', null, 1),
        element('bg-btn', 'app', 5, { role: 'button', focusability: 'focusable', column: 4 }),
        element('modal', 'app', 12, {
          role: 'dialog',
          ariaModal: true,
          active: true,
          column: 2,
        }),
        element('close-btn', 'modal', 16, { role: 'button', focusability: 'focusable' }),
      ],
    });

    expect(result).toEqual({
      validatorVersion: ARIA_MODAL_BACKGROUND_FOCUS_VERSION,
      documentId: 'doc-1',
      status: 'complete',
      reason: 'none',
      activeModalId: 'modal',
      activeModalLocation: { path: 'src/dialog.tsx', line: 12, column: 2 },
      mappingVersion: '2026.1',
      diagnostics: [
        {
          code: 'external_tab_stop_while_modal_active',
          modalId: 'modal',
          modalLocation: { path: 'src/dialog.tsx', line: 12, column: 2 },
          controlId: 'bg-btn',
          controlLocation: { path: 'src/dialog.tsx', line: 5, column: 4 },
          wcag: ['2.4.3', '2.1.2'],
          mappingVersion: '2026.1',
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
      incompleteObservations: 0,
      evidenceCeiling: 'static_tool',
    });
  });

  it('resolves descendants through nested wrappers inside the active modal', () => {
    const result = run({
      activeModalId: 'modal',
      elements: [
        element('root', null, 1),
        element('modal', 'root', 10, { role: 'dialog', ariaModal: true, active: true }),
        element('wrapper-1', 'modal', 11),
        element('wrapper-2', 'wrapper-1', 12),
        element('wrapper-3', 'wrapper-2', 13),
        element('confirm-btn', 'wrapper-3', 14, { role: 'button', focusability: 'focusable' }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.incompleteObservations).toBe(0);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('treats an inactive dialog with aria-modal=true as having no active modal', () => {
    const result = run({
      elements: [
        element('root', null, 1),
        element('bg-link', 'root', 4, { role: 'link', focusability: 'focusable' }),
        element('dialog', 'root', 10, { role: 'dialog', ariaModal: true, active: false }),
      ],
    });

    expect(result.status).toBe('no_active_modal');
    expect(result.reason).toBe('no_active_modal');
    expect(result.activeModalId).toBeNull();
    expect(result.activeModalLocation).toBeNull();
    expect(result.diagnostics).toEqual([]);
  });

  it('reports no external tab stops for an inert background', () => {
    const result = run({
      activeModalId: 'modal',
      elements: [
        element('root', null, 1),
        element('inert-bg', 'root', 2),
        element('bg-btn', 'inert-bg', 4, { role: 'button', focusability: 'not_focusable' }),
        element('bg-input', 'inert-bg', 6, { role: 'textbox', focusability: 'not_focusable' }),
        element('modal', 'root', 10, { role: 'dialog', ariaModal: true, active: true }),
        element('modal-btn', 'modal', 12, { role: 'button', focusability: 'focusable' }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.reason).toBe('none');
    expect(result.diagnostics).toEqual([]);
    expect(result.incompleteObservations).toBe(0);
  });

  it('handles multiple disconnected dialogs when only one is active', () => {
    const result = run({
      elements: [
        element('dialog-a', null, 10, { role: 'dialog', ariaModal: true, active: true }),
        element('dialog-a-btn', 'dialog-a', 12, { role: 'button', focusability: 'focusable' }),
        element('dialog-b', null, 30, { role: 'dialog', ariaModal: true, active: false }),
        element('dialog-b-btn', 'dialog-b', 32, { role: 'button', focusability: 'focusable' }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.activeModalId).toBe('dialog-a');
    expect(result.diagnostics.map((d) => d.controlId)).toEqual(['dialog-b-btn']);
  });

  it('treats multiple disconnected active modal roots as inconclusive', () => {
    const result = run({
      elements: [
        element('dialog-a', null, 10, { role: 'dialog', ariaModal: true, active: true }),
        element('dialog-b', null, 30, { role: 'dialog', ariaModal: true, active: true }),
        element('bg-btn', null, 5, { role: 'button', focusability: 'focusable' }),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.reason).toBe('ambiguous_active_modal');
    expect(result.activeModalId).toBeNull();
    expect(result.activeModalLocation).toBeNull();
    expect(result.diagnostics).toEqual([]);
  });

  it('treats explicit activeModalId conflicting with another active element as inconclusive', () => {
    const result = run({
      activeModalId: 'dialog-a',
      elements: [
        element('dialog-a', null, 10, { role: 'dialog', ariaModal: true, active: true }),
        element('dialog-b', null, 30, { role: 'dialog', ariaModal: true, active: true }),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.reason).toBe('ambiguous_active_modal');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports confirmed external tab stops while marking incomplete focus observations', () => {
    const result = run({
      activeModalId: 'modal',
      elements: [
        element('root', null, 1),
        element('known-btn', 'root', 4, { role: 'button', focusability: 'focusable' }),
        element('unknown-btn', 'root', 6, { role: 'button', focusability: 'unknown' }),
        element('modal', 'root', 10, { role: 'dialog', ariaModal: true, active: true }),
        element('modal-unknown', 'modal', 12, { role: 'button', focusability: 'unknown' }),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.reason).toBe('incomplete_focus_observations');
    expect(result.incompleteObservations).toBe(1);
    expect(result.diagnostics.map((d) => d.controlId)).toEqual(['known-btn']);
  });

  it('returns inconclusive when containment facts are incomplete', () => {
    const result = run({
      activeModalId: 'modal',
      containmentComplete: false,
      elements: [
        element('root', null, 1),
        element('bg-btn', 'root', 4, { role: 'button', focusability: 'focusable' }),
        element('modal', 'root', 10, { role: 'dialog', ariaModal: true, active: true }),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.reason).toBe('incomplete_containment');
    expect(result.activeModalId).toBe('modal');
    expect(result.diagnostics).toEqual([]);
  });

  it('produces identical diagnostics regardless of element input order', () => {
    const elements: AriaModalFocusElement[] = [
      element('btn-z', 'root', 25, { path: 'src/b.tsx', focusability: 'focusable' }),
      element('btn-a', 'root', 3, { path: 'src/a.tsx', focusability: 'focusable', column: 8 }),
      element('btn-b', 'root', 3, { path: 'src/a.tsx', focusability: 'focusable', column: 2 }),
      element('modal', 'root', 10, { role: 'dialog', ariaModal: true, active: true }),
      element('root', null, 1),
    ];

    const forward = run({ activeModalId: 'modal', elements });
    const reversed = run({ activeModalId: 'modal', elements: [...elements].reverse() });

    expect(forward.diagnostics.map((d) => d.controlId)).toEqual(['btn-b', 'btn-a', 'btn-z']);
    expect(reversed).toEqual(forward);
  });

  it('does not mutate caller inputs or leak mutable references', () => {
    const wcag = ['2.4.3'];
    const elements = [
      element('root', null, 1),
      element('bg-btn', 'root', 4, { focusability: 'focusable' }),
      element('modal', 'root', 10, { role: 'dialog', active: true }),
    ];
    const result = run({
      activeModalId: 'modal',
      mapping: { version: '2026.1', wcag },
      elements,
    });

    wcag.push('4.1.2');
    expect(result.diagnostics[0]?.wcag).toEqual(['2.4.3']);
  });

  it('rejects malformed inputs, duplicate identities, missing parents, and cycles', () => {
    // Missing parent reference
    expect(() =>
      run({
        elements: [element('orphan', 'does-not-exist', 1)],
      }),
    ).toThrow('invalid normalized input');

    // Duplicate element id
    expect(() =>
      run({
        elements: [element('dup', null, 1), element('dup', null, 2)],
      }),
    ).toThrow('invalid normalized input');

    // Self cycle
    expect(() =>
      run({
        elements: [element('self', 'self', 1)],
      }),
    ).toThrow('invalid normalized input');

    // Multi-node cycle
    expect(() =>
      run({
        elements: [element('a', 'b', 1), element('b', 'a', 2)],
      }),
    ).toThrow('invalid normalized input');

    // activeModalId not found
    expect(() =>
      run({
        activeModalId: 'missing',
        elements: [element('root', null, 1)],
      }),
    ).toThrow('invalid normalized input');

    // activeModalId contradicts active: false
    expect(() =>
      run({
        activeModalId: 'modal',
        elements: [element('modal', null, 1, { active: false })],
      }),
    ).toThrow('invalid normalized input');

    // Invalid WCAG criterion and empty WCAG list
    expect(() =>
      run({
        mapping: { version: '2026.1', wcag: [] },
        elements: [element('root', null, 1)],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        mapping: { version: '2026.1', wcag: ['2.4.3', '2.4.3'] },
        elements: [element('root', null, 1)],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        mapping: { version: '2026.1', wcag: ['9.9.9'] },
        elements: [element('root', null, 1)],
      }),
    ).toThrow('invalid normalized input');

    // Invalid focusability
    expect(() =>
      run({
        elements: [element('root', null, 1, { focusability: 'maybe' as never })],
      }),
    ).toThrow('invalid normalized input');

    // Invalid path traversal
    expect(() =>
      run({
        elements: [element('root', null, 1, { path: '../outside.tsx' })],
      }),
    ).toThrow('invalid normalized input');

    // Sparse array
    const sparse: AriaModalFocusElement[] = [];
    sparse[1] = element('root', null, 1);
    expect(() => run({ elements: sparse })).toThrow('invalid normalized input');

    // Oversized inventory
    const oversized = Array.from({ length: 1001 }, (_, i) => element(`e-${i}`, null, i + 1));
    expect(() => run({ elements: oversized })).toThrow('invalid normalized input');
  });
});
