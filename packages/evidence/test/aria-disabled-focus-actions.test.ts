import { describe, expect, it } from 'vitest';
import { evaluateAriaDisabledFocusActions } from '../src/aria-disabled-focus-actions.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-static',
  toolVersion: '1.0.0',
};
const mappings = {
  version: 'accessfirst-aria-2',
  rules: [
    {
      tool: 'accessfirst-static',
      toolVersion: '1.0.0',
      rule: 'disabled-control-activation',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const disabled = {
  kind: 'disabled' as const,
  documentId: 'doc',
  stateId: 'open',
  controlId: 'item',
  ariaDisabled: true as const,
  nativeDisabled: false,
  rule: 'disabled-control-activation',
  location: { path: 'src/menu.tsx', line: 8 },
};
const activation = {
  kind: 'activation' as const,
  documentId: 'doc',
  stateId: 'open',
  controlId: 'item',
  action: 'Enter',
  modality: 'keyboard' as const,
  certainty: 'unconditional' as const,
  nativeDisabled: false,
  rule: 'disabled-control-activation',
  location: { path: 'src/menu.tsx', line: 14 },
};
const changed = [{ path: 'src/menu.tsx', lines: [{ start: 1, end: 20 }] }];
const run = (observations: unknown, files: unknown = changed) =>
  evaluateAriaDisabledFocusActions(
    provenance as never,
    mappings as never,
    observations as never,
    files as never,
  );

describe('ARIA disabled control activation', () => {
  it('reports a mapped unconditional keyboard activation of an aria-disabled control', () => {
    expect(run([disabled, activation]).diagnostics).toMatchObject([
      {
        rule: 'disabled-control-activation',
        mapping: 'mapped',
        wcag: ['4.1.2'],
        location: { path: 'src/menu.tsx', line: 14 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('allows a focusable disabled item without activation', () => {
    expect(run([disabled]).diagnostics).toEqual([]);
  });

  it('does not report guarded activation or focus-only navigation', () => {
    expect(run([disabled, { ...activation, certainty: 'guarded' }]).diagnostics).toEqual([]);
    expect(
      run([
        disabled,
        { ...activation, kind: 'focus', action: 'Tab', modality: 'keyboard', certainty: 'focus' },
      ]).diagnostics,
    ).toEqual([]);
  });

  it('excludes unresolved delegation and native disabled controls', () => {
    expect(run([disabled, { ...activation, certainty: 'unresolved' }]).diagnostics).toEqual([]);
    expect(
      run([
        { ...disabled, nativeDisabled: true },
        { ...activation, nativeDisabled: true },
      ]).diagnostics,
    ).toEqual([]);
  });

  it('keeps control identity scoped by document and normalized UI state', () => {
    expect(run([disabled, { ...activation, stateId: 'closed' }]).diagnostics).toEqual([]);
    expect(run([disabled, { ...activation, documentId: 'other' }]).diagnostics).toEqual([]);
    expect(run([disabled, { ...activation, controlId: 'other' }]).diagnostics).toEqual([]);
  });

  it('requires explicit aria-disabled true and a named keyboard or pointer action', () => {
    expect(run([activation]).diagnostics).toEqual([]);
    expect(() => run([disabled, { ...activation, action: '' }])).toThrow(
      'invalid normalized input',
    );
  });

  it('suppresses ambiguous facts and findings outside changed lines', () => {
    expect(
      run([disabled, activation, { ...activation, certainty: 'guarded' }]).diagnostics,
    ).toEqual([]);
    expect(
      run([disabled, { ...activation, location: { path: 'src/menu.tsx', line: 21 } }]),
    ).toMatchObject({
      diagnostics: [],
      unchanged: 1,
    });
  });
});
