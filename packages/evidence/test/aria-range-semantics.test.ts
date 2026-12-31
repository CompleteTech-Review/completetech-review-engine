import { describe, expect, it } from 'vitest';
import {
  ARIA_RANGE_SEMANTICS_MAX_ITEMS,
  ARIA_RANGE_SEMANTICS_VERSION,
  checkAriaRangeSemantics,
  type AriaRangeObservation,
} from '../src/aria-range-semantics.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-normalizer',
  toolVersion: '1.0.0',
};

const inventory = {
  version: 'aria-range-inventory-1',
  roles: [
    {
      role: 'slider',
      defaultMin: 0,
      defaultMax: 100,
      rule: 'aria/range',
    },
    {
      role: 'progressbar',
      defaultMin: 0,
      defaultMax: 100,
      rule: 'aria/range',
    },
    {
      role: 'spinbutton',
      defaultMin: null,
      defaultMax: null,
      rule: 'aria/range',
    },
  ],
};

const mappings = {
  version: 'accessfirst-map-1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: 'aria/range',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};

const literal = (text: string) => ({ kind: 'literal' as const, text });
const dynamic = { kind: 'dynamic' as const };

const widget = (
  declarations: AriaRangeObservation['declarations'],
  overrides: Partial<AriaRangeObservation> = {},
): AriaRangeObservation => ({
  role: 'slider',
  location: { path: 'src/view.tsx', line: 12, column: 4 },
  declarations,
  ...overrides,
});

const run = (
  observations: readonly AriaRangeObservation[],
  overrides: Record<string, unknown> = {},
) =>
  checkAriaRangeSemantics({
    provenance,
    inventoryVersion: inventory.version,
    inventory,
    mappings,
    observations,
    ...overrides,
  });

describe('static ARIA range semantics', () => {
  it('accepts valid values including boundary equality, zero, negative, and decimal values', () => {
    const result = run([
      widget([
        { attribute: 'aria-valuemin', value: literal('0') },
        { attribute: 'aria-valuemax', value: literal('100') },
        { attribute: 'aria-valuenow', value: literal('0') },
      ]),
      widget(
        [
          { attribute: 'aria-valuemin', value: literal('0') },
          { attribute: 'aria-valuemax', value: literal('100') },
          { attribute: 'aria-valuenow', value: literal('100') },
        ],
        { location: { path: 'src/view.tsx', line: 13, column: 4 } },
      ),
      widget(
        [
          { attribute: 'aria-valuemin', value: literal('-10.5') },
          { attribute: 'aria-valuemax', value: literal('-0.5') },
          { attribute: 'aria-valuenow', value: literal('-5.25') },
        ],
        { location: { path: 'src/view.tsx', line: 14, column: 4 } },
      ),
      widget(
        [
          { attribute: 'aria-valuemin', value: literal('-0') },
          { attribute: 'aria-valuemax', value: literal('0.5') },
          { attribute: 'aria-valuenow', value: literal('0.25') },
        ],
        { location: { path: 'src/view.tsx', line: 15, column: 4 } },
      ),
    ]);

    expect(result.validatorVersion).toBe(ARIA_RANGE_SEMANTICS_VERSION);
    expect(result.inventoryVersion).toBe(inventory.version);
    expect(result.mappingVersion).toBe(mappings.version);
    expect(result.diagnostics).toHaveLength(4);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic).toMatchObject({
        status: 'valid',
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
    expect(result.diagnostics[3]?.effectiveRange).toEqual({ min: 0, max: 0.5, now: 0.25 });
  });

  it('reports inverted bounds with location and mapped Tier 0 evidence', () => {
    const result = run([
      widget([
        { attribute: 'aria-valuemin', value: literal('10') },
        { attribute: 'aria-valuemax', value: literal('5') },
        { attribute: 'aria-valuenow', value: literal('7') },
      ]),
    ]);

    expect(result.diagnostics[0]).toEqual({
      role: 'slider',
      location: { path: 'src/view.tsx', line: 12, column: 4 },
      status: 'invalid',
      violation: 'inverted_bounds',
      effectiveRange: { min: 10, max: 5, now: 7 },
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('reports inverted bounds even when aria-valuenow is omitted', () => {
    const result = run([
      widget(
        [
          { attribute: 'aria-valuemin', value: literal('20') },
          { attribute: 'aria-valuemax', value: literal('10') },
        ],
        { role: 'progressbar' },
      ),
    ]);

    expect(result.diagnostics[0]).toMatchObject({
      role: 'progressbar',
      status: 'invalid',
      violation: 'inverted_bounds',
      effectiveRange: { min: 20, max: 10 },
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
  });

  it('reports explicit current values outside the effective range', () => {
    const result = run([
      widget([{ attribute: 'aria-valuenow', value: literal('-0.01') }]),
      widget([{ attribute: 'aria-valuenow', value: literal('100.01') }], {
        location: { path: 'src/view.tsx', line: 13, column: 4 },
      }),
    ]);

    expect(result.diagnostics[0]).toMatchObject({
      status: 'invalid',
      violation: 'value_out_of_range',
      effectiveRange: { min: 0, max: 100, now: -0.01 },
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
    expect(result.diagnostics[1]).toMatchObject({
      status: 'invalid',
      violation: 'value_out_of_range',
      effectiveRange: { min: 0, max: 100, now: 100.01 },
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
  });

  it('applies inventory defaults for omitted bounds and keeps omitted valuenow indeterminate', () => {
    const result = run([
      widget([], { role: 'progressbar' }),
      widget([{ attribute: 'aria-valuenow', value: literal('50') }], {
        role: 'progressbar',
        location: { path: 'src/view.tsx', line: 13, column: 4 },
      }),
    ]);

    expect(result.diagnostics[0]).toMatchObject({
      role: 'progressbar',
      status: 'indeterminate',
      reason: 'indeterminate_widget',
      effectiveRange: { min: 0, max: 100 },
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.diagnostics[1]).toMatchObject({
      role: 'progressbar',
      status: 'valid',
      effectiveRange: { min: 0, max: 100, now: 50 },
    });
  });

  it('keeps dynamic expressions, missing roles, unknown roles, and unknown defaults distinct', () => {
    expect(
      run([widget([{ attribute: 'aria-valuenow', value: dynamic }])]).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'dynamic_value' });

    expect(
      run([widget([{ attribute: 'aria-valuemin', value: dynamic }])]).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'dynamic_value' });

    expect(
      run([widget([{ attribute: 'aria-valuenow', value: literal('50') }], { role: null })])
        .diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'unresolved_role' });

    expect(
      run([
        widget([{ attribute: 'aria-valuenow', value: literal('50') }], { role: 'custom-gauge' }),
      ]).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'unknown_role' });

    expect(
      run([widget([{ attribute: 'aria-valuenow', value: literal('50') }], { role: 'spinbutton' })])
        .diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'unknown_default' });
  });

  it('keeps nonfinite and malformed numeric literals inconclusive', () => {
    const cases = ['NaN', 'Infinity', '-Infinity', '1e309', '10px', '0x10', ''];
    for (const bad of cases) {
      expect(
        run([widget([{ attribute: 'aria-valuenow', value: literal(bad) }])]).diagnostics[0],
      ).toMatchObject({ status: 'inconclusive', reason: 'invalid_number' });
    }
  });

  it('reports conflicting declarations for the same attribute as inconclusive', () => {
    const result = run([
      widget([
        { attribute: 'aria-valuemin', value: literal('0') },
        { attribute: 'aria-valuemin', value: literal('10') },
        { attribute: 'aria-valuemax', value: literal('100') },
        { attribute: 'aria-valuenow', value: literal('50') },
      ]),
    ]);

    expect(result.diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'conflicting_declarations',
    });
  });

  it('leaves missing WCAG mappings and inventory version mismatches inconclusive', () => {
    expect(
      run([widget([{ attribute: 'aria-valuenow', value: literal('150') }])], {
        mappings: { version: 'accessfirst-map-1', rules: [] },
      }).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'missing_wcag_mapping' });

    expect(
      run([widget([{ attribute: 'aria-valuenow', value: literal('150') }])], {
        inventoryVersion: 'aria-range-inventory-old',
      }).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'version_mismatch' });
  });

  it('distinguishes two widgets on the same line and sorts diagnostics deterministically', () => {
    const rightWidget = widget(
      [
        { attribute: 'aria-valuemin', value: literal('0') },
        { attribute: 'aria-valuemax', value: literal('10') },
        { attribute: 'aria-valuenow', value: literal('15') },
      ],
      { widgetId: 'second', location: { path: 'src/view.tsx', line: 12, column: 32 } },
    );
    const leftWidget = widget(
      [
        { attribute: 'aria-valuemin', value: literal('0') },
        { attribute: 'aria-valuemax', value: literal('10') },
        { attribute: 'aria-valuenow', value: literal('5') },
      ],
      { widgetId: 'first', location: { path: 'src/view.tsx', line: 12, column: 4 } },
    );

    const resultA = run([rightWidget, leftWidget]);
    const resultB = run([leftWidget, rightWidget]);

    expect(resultA.diagnostics).toHaveLength(2);
    expect(resultA.diagnostics).toEqual(resultB.diagnostics);
    expect(resultA.diagnostics[0]).toMatchObject({
      widgetId: 'first',
      location: { path: 'src/view.tsx', line: 12, column: 4 },
      status: 'valid',
    });
    expect(resultA.diagnostics[1]).toMatchObject({
      widgetId: 'second',
      location: { path: 'src/view.tsx', line: 12, column: 32 },
      status: 'invalid',
      violation: 'value_out_of_range',
    });
  });

  it('strips extra location fields recognized nowhere in the ARIA evidence mapper', () => {
    const result = run([
      widget([{ attribute: 'aria-valuenow', value: literal('50') }], {
        location: { path: 'src/view.tsx', line: 12, column: 4, extra: 'raw metadata' } as never,
      }),
    ]);

    expect(result.diagnostics[0]?.location).toEqual({
      path: 'src/view.tsx',
      line: 12,
      column: 4,
    });
  });

  it('rejects nonfinite inventory defaults, duplicate roles, and over-limit inputs', () => {
    expect(() =>
      run([], {
        inventory: {
          version: inventory.version,
          roles: [{ role: 'slider', defaultMin: Number.NaN, defaultMax: 100, rule: 'aria/range' }],
        },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run([], {
        inventory: {
          version: inventory.version,
          roles: [
            { role: 'slider', defaultMin: 0, defaultMax: 100, rule: 'aria/range' },
            { role: 'slider', defaultMin: 0, defaultMax: 10, rule: 'aria/range' },
          ],
        },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run(Array.from({ length: ARIA_RANGE_SEMANTICS_MAX_ITEMS + 1 }, () => widget([]))),
    ).toThrow('invalid normalized input');
  });
});
