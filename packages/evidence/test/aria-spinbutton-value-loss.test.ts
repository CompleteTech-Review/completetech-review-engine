import { describe, expect, it } from 'vitest';
import {
  ARIA_SPINBUTTON_VALUE_LOSS_VERSION,
  evaluateAriaSpinbuttonValueLoss,
  type AriaSpinbuttonControlObservation,
  type AriaSpinbuttonValueObservation,
} from '../src/aria-spinbutton-value-loss.js';

const d = (value: string): AriaSpinbuttonValueObservation => ({ kind: 'decimal', value });
const at = (
  input: string,
  aria: string,
  overrides: Partial<AriaSpinbuttonControlObservation> = {},
): AriaSpinbuttonControlObservation => ({
  id: 'quantity',
  treeScope: 'document',
  editable: true,
  inputValue: d(input),
  accessibilityValue: d(aria),
  location: { path: 'src/quantity.tsx', line: 8 },
  ...overrides,
});
const run = (before: AriaSpinbuttonControlObservation, after: AriaSpinbuttonControlObservation) =>
  evaluateAriaSpinbuttonValueLoss({
    mappingVersion: 'aria-map-7',
    before: { controls: [before] },
    after: { controls: [after] },
  });

describe('ARIA spinbutton value loss', () => {
  it('versions the internal detector and caps evidence at static_tool', () => {
    expect(ARIA_SPINBUTTON_VALUE_LOSS_VERSION).toBe('1.0.0');
    expect(run(at('2', '2'), at('3', '2'))).toMatchObject({
      status: 'complete',
      mappingVersion: 'aria-map-7',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'retained_accessibility_value',
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it.each([
    ['increment', '2', '3'],
    ['decrement', '3', '2'],
  ])('finds stale values after %s', (_action, before, after) => {
    expect(run(at(before, before), at(after, before)).diagnostics).toHaveLength(1);
  });

  it('compares equivalent decimal spellings exactly', () => {
    expect(run(at('1.0', '1.00'), at('1.000', '1'))).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(run(at('1.0', '1.0'), at('1.25', '1.00')).diagnostics).toHaveLength(1);
  });

  it('handles zero and negative values', () => {
    expect(run(at('-1.5', '-1.50'), at('0', '-1.5')).diagnostics).toHaveLength(1);
    expect(run(at('0', '0'), at('-0.25', '0.00')).diagnostics).toHaveLength(1);
  });

  it('leaves localized, formatted, partial and unresolved values inconclusive', () => {
    const localized = evaluateAriaSpinbuttonValueLoss({
      mappingVersion: 'm1',
      before: { controls: [at('1', '1', { inputValue: { kind: 'formatted' } })] },
      after: { controls: [at('2', '1', { inputValue: { kind: 'formatted' } })] },
    });
    expect(localized).toMatchObject({
      status: 'incomplete',
      incompleteControls: 1,
      diagnostics: [],
    });
    const partial = run(at('1', '1'), at('2', '1', { inputValue: { kind: 'partial' } }));
    expect(partial).toMatchObject({ status: 'incomplete', diagnostics: [] });
    const formatted = run(
      at('1000', '1000'),
      at('2000', '1', { accessibilityValue: { kind: 'formatted' } }),
    );
    expect(formatted).toMatchObject({ status: 'incomplete', diagnostics: [] });
    const unresolved = run(at('1', '1'), at('2', '1', { accessibilityValue: { kind: 'dynamic' } }));
    expect(unresolved).toMatchObject({ status: 'incomplete', diagnostics: [] });
  });

  it('does not pair IDs swapped across tree scopes', () => {
    const beforeA = at('1', '1', { id: 'field-a', treeScope: 'shadow-a' });
    const beforeB = at('5', '5', { id: 'field-b', treeScope: 'shadow-b' });
    const afterA = at('2', '1', { id: 'field-b', treeScope: 'shadow-a' });
    const afterB = at('6', '5', { id: 'field-a', treeScope: 'shadow-b' });
    const result = evaluateAriaSpinbuttonValueLoss({
      mappingVersion: 'aria-map-7',
      before: { controls: [beforeA, beforeB] },
      after: { controls: [afterA, afterB] },
    });
    expect(result).toMatchObject({ status: 'incomplete', incompleteControls: 2, diagnostics: [] });
  });

  it('does not report a mismatch that already existed before the value changed', () => {
    expect(run(at('1', '0'), at('2', '0'))).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(run(at('1', '1'), at('2', '2'))).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('does not report unchanged values and ignores non-editable controls', () => {
    expect(run(at('4', '4'), at('4.0', '4.00')).diagnostics).toEqual([]);
    expect(run(at('4', '4'), at('5', '4', { editable: false })).diagnostics).toEqual([]);
  });

  it('rejects malformed and oversized observations', () => {
    expect(() => run(at('1e3', '1e3'), at('2', '1'))).toThrow('invalid normalized input');
    expect(() => run(at('NaN', '0'), at('1', '0'))).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaSpinbuttonValueLoss({
        mappingVersion: 'm1',
        before: { controls: Array(1001).fill(at('1', '1')) },
        after: { controls: [] },
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(at('1', '1'), at('2', '1', { location: { path: '../outside.ts', line: 2 } })),
    ).toThrow('invalid normalized input');
  });
});
