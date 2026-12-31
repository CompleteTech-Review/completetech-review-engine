import { describe, expect, it } from 'vitest';
import {
  ARIA_RANGE_CONSISTENCY_VERSION,
  evaluateAriaRangeConsistency,
  type AriaRangeAttribute,
  type AriaRangeConsistencyInput,
  type AriaRangeValueObservation,
} from '../src/aria-range-consistency.js';

const mapping: AriaRangeConsistencyInput['mapping'] = {
  version: 'accessfirst-range-1',
  roles: [
    { role: 'slider', supportsRange: true, wcag: ['4.1.2'] },
    { role: 'progressbar', supportsRange: true },
    { role: 'button', supportsRange: false, wcag: ['4.1.2'] },
  ],
};

const num = (value: number): AriaRangeValueObservation => ({ kind: 'number', value });
const missing: AriaRangeValueObservation = { kind: 'missing' };
const dynamic: AriaRangeValueObservation = { kind: 'dynamic' };
const unsupported: AriaRangeValueObservation = { kind: 'unsupported' };

const value = (attribute: AriaRangeAttribute, observation: AriaRangeValueObservation) => ({
  attribute,
  observation,
});

const element = (
  role: string,
  path: string,
  values: readonly {
    readonly attribute: AriaRangeAttribute;
    readonly observation: AriaRangeValueObservation;
  }[],
  attributesComplete = true,
  line = 12,
  column?: number,
) => ({
  role,
  location: column === undefined ? { path, line } : { path, line, column },
  values,
  attributesComplete,
});

const run = (
  elements: AriaRangeConsistencyInput['elements'],
  rules: AriaRangeConsistencyInput['mapping'] = mapping,
) => evaluateAriaRangeConsistency({ mapping: rules, elements });

describe('ARIA range consistency', () => {
  it('exports a module version and caps evidence at static_tool', () => {
    expect(ARIA_RANGE_CONSISTENCY_VERSION).toBe('1.0.0');
    const result = run([
      element('slider', 'src/volume.tsx', [
        value('aria-valuemin', num(0)),
        value('aria-valuemax', num(100)),
        value('aria-valuenow', num(50)),
      ]),
    ]);
    expect(result).toEqual({
      status: 'complete',
      mappingVersion: 'accessfirst-range-1',
      diagnostics: [],
      incompleteElements: 0,
      evidenceCeiling: 'static_tool',
    });
  });

  it('reports reversed bounds and suppresses value comparisons against reversed bounds', () => {
    const result = run([
      element(
        'slider',
        'src/range.tsx',
        [
          value('aria-valuemin', num(10)),
          value('aria-valuemax', num(5)),
          value('aria-valuenow', num(7)),
        ],
        true,
        4,
        2,
      ),
    ]);
    expect(result).toEqual({
      status: 'complete',
      mappingVersion: 'accessfirst-range-1',
      diagnostics: [
        {
          code: 'reversed_bounds',
          role: 'slider',
          location: { path: 'src/range.tsx', line: 4, column: 2 },
          wcag: ['4.1.2'],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
      incompleteElements: 0,
      evidenceCeiling: 'static_tool',
    });
  });

  it('handles negative and decimal values and allows exact endpoints', () => {
    const valid = run([
      element('slider', 'src/temp.tsx', [
        value('aria-valuemin', num(-10.5)),
        value('aria-valuemax', num(-1.25)),
        value('aria-valuenow', num(-10.5)),
      ]),
      element('slider', 'src/temp.tsx', [
        value('aria-valuemin', num(-10.5)),
        value('aria-valuemax', num(-1.25)),
        value('aria-valuenow', num(-1.25)),
      ]),
      element('slider', 'src/equal.tsx', [
        value('aria-valuemin', num(0.5)),
        value('aria-valuemax', num(0.5)),
        value('aria-valuenow', num(0.5)),
      ]),
    ]);
    expect(valid).toMatchObject({ status: 'complete', diagnostics: [], incompleteElements: 0 });

    const invalid = run([
      element('slider', 'src/low.tsx', [
        value('aria-valuemin', num(-10.5)),
        value('aria-valuemax', num(-1.25)),
        value('aria-valuenow', num(-10.51)),
      ]),
      element('slider', 'src/high.tsx', [
        value('aria-valuemin', num(-10.5)),
        value('aria-valuemax', num(-1.25)),
        value('aria-valuenow', num(-1.24)),
      ]),
    ]);
    expect(invalid.diagnostics).toMatchObject([
      {
        code: 'value_above_max',
        role: 'slider',
        attribute: 'aria-valuenow',
        location: { path: 'src/high.tsx', line: 12 },
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'value_below_min',
        role: 'slider',
        attribute: 'aria-valuenow',
        location: { path: 'src/low.tsx', line: 12 },
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('supports indeterminate progress without treating missing values as zero', () => {
    const result = run([
      element('progressbar', 'src/loader.tsx', [
        value('aria-valuemin', num(10)),
        value('aria-valuemax', num(20)),
        value('aria-valuenow', missing),
      ]),
      element('progressbar', 'src/reversed.tsx', [
        value('aria-valuemin', num(20)),
        value('aria-valuemax', num(10)),
        value('aria-valuenow', missing),
      ]),
    ]);
    expect(result).toMatchObject({
      status: 'complete',
      incompleteElements: 0,
      diagnostics: [
        {
          code: 'reversed_bounds',
          role: 'progressbar',
          location: { path: 'src/reversed.tsx', line: 12 },
          wcag: [],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('checks known bounds without inventing defaults for missing bounds', () => {
    const result = run([
      element('progressbar', 'src/no-min.tsx', [
        value('aria-valuemin', missing),
        value('aria-valuemax', num(10)),
        value('aria-valuenow', num(-5)),
      ]),
      element('progressbar', 'src/no-max.tsx', [
        value('aria-valuemin', num(10)),
        value('aria-valuemax', missing),
        value('aria-valuenow', num(5)),
      ]),
    ]);
    expect(result.diagnostics.map((d) => [d.location.path, d.code, d.wcag])).toEqual([
      ['src/no-max.tsx', 'value_below_min', []],
    ]);
  });

  it('keeps dynamic and unsupported values distinct from zero and marks coverage incomplete', () => {
    const result = run([
      element('slider', 'src/dynamic.tsx', [
        value('aria-valuemin', dynamic),
        value('aria-valuemax', num(10)),
        value('aria-valuenow', num(-1)),
      ]),
      element('slider', 'src/unsupported.tsx', [
        value('aria-valuemin', num(1)),
        value('aria-valuemax', unsupported),
        value('aria-valuenow', num(0)),
      ]),
      element('slider', 'src/dynamic-value.tsx', [
        value('aria-valuemin', num(1)),
        value('aria-valuemax', num(10)),
        value('aria-valuenow', dynamic),
      ]),
    ]);
    expect(result).toMatchObject({ status: 'incomplete', incompleteElements: 3 });
    expect(result.diagnostics.map((d) => [d.location.path, d.code])).toEqual([
      ['src/unsupported.tsx', 'value_below_min'],
    ]);
  });

  it('marks partial attribute inventories incomplete while checking observed bounds', () => {
    const result = run([
      element('slider', 'src/partial-clean.tsx', [value('aria-valuemin', num(10))], false),
      element(
        'slider',
        'src/partial-bad.tsx',
        [value('aria-valuemin', num(10)), value('aria-valuemax', num(5))],
        false,
      ),
    ]);
    expect(result).toMatchObject({ status: 'incomplete', incompleteElements: 2 });
    expect(result.diagnostics.map((d) => [d.location.path, d.code])).toEqual([
      ['src/partial-bad.tsx', 'reversed_bounds'],
    ]);
  });

  it('ignores non-range roles and reports unknown roles as incomplete', () => {
    const result = run([
      element('button', 'src/btn.tsx', [
        value('aria-valuemin', num(10)),
        value('aria-valuemax', num(5)),
      ]),
      element('mystery', 'src/mystery.tsx', [
        value('aria-valuemin', num(0)),
        value('aria-valuemax', num(10)),
      ]),
    ]);
    expect(result).toMatchObject({
      status: 'incomplete',
      incompleteElements: 1,
      diagnostics: [
        {
          code: 'unknown_role',
          role: 'mystery',
          location: { path: 'src/mystery.tsx', line: 12 },
          wcag: [],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('rejects duplicate attributes, duplicate role rules, non-finite numbers and malformed paths', () => {
    expect(() =>
      run([
        element('slider', 'src/dup.tsx', [
          value('aria-valuemin', num(0)),
          value('aria-valuemin', num(1)),
        ]),
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      run([], {
        version: 'v1',
        roles: [
          { role: 'slider', supportsRange: true },
          { role: 'slider', supportsRange: false },
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run([element('slider', 'src/nan.tsx', [value('aria-valuenow', num(Number.NaN))])]),
    ).toThrow('invalid normalized input');

    expect(() =>
      run([
        element('slider', 'src/inf.tsx', [value('aria-valuemax', num(Number.POSITIVE_INFINITY))]),
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      run([element('slider', '../escape.tsx', [value('aria-valuemin', num(0))])]),
    ).toThrow('invalid normalized input');
  });

  it('sorts diagnostics deterministically across files', () => {
    const result = run([
      element('slider', 'z.tsx', [value('aria-valuemin', num(2)), value('aria-valuemax', num(1))]),
      element('slider', 'a.tsx', [value('aria-valuemin', num(2)), value('aria-valuemax', num(1))]),
    ]);
    expect(result.diagnostics.map((d) => d.location.path)).toEqual(['a.tsx', 'z.tsx']);
  });

  it('sorts line and column numbers numerically within a file', () => {
    const bounds = [value('aria-valuemin', num(2)), value('aria-valuemax', num(1))];
    const result = run([
      element('slider', 'a.tsx', bounds, true, 4),
      element('slider', 'a.tsx', bounds, true, 12),
      element('slider', 'a.tsx', bounds, true, 2, 10),
      element('slider', 'a.tsx', bounds, true, 2, 2),
      element('slider', 'a.tsx', bounds, true, 2),
    ]);
    expect(result.diagnostics.map((d) => [d.location.line, d.location.column])).toEqual([
      [2, undefined],
      [2, 2],
      [2, 10],
      [4, undefined],
      [12, undefined],
    ]);
  });
});
