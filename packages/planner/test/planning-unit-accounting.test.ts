import { describe, expect, it } from 'vitest';
import {
  decidePlanningUnitAccounting,
  type PlanningAccountingInput,
} from '../src/planning-unit-accounting.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'session' };
const input: PlanningAccountingInput = {
  scope,
  quoteUnits: 3,
  initialDraftVersion: 'draft-1',
  rewrites: [
    { scope, draftVersion: 'draft-2' },
    { scope, draftVersion: 'draft-2' },
    { scope, draftVersion: 'draft-3' },
  ],
};

describe('offline planning unit decisions', () => {
  it('reserves at session start before any draft exists', () => {
    const result = decidePlanningUnitAccounting({ scope, quoteUnits: 3, rewrites: [] });
    expect(result).toMatchObject([{ kind: 'reserve', units: 3 }]);
    expect(() =>
      decidePlanningUnitAccounting({
        scope,
        quoteUnits: 3,
        rewrites: [{ scope, draftVersion: 'draft-2' }],
      }),
    ).toThrow();
  });

  it('reserves the quote and one unit per distinct committed rewrite', () => {
    const result = decidePlanningUnitAccounting(input);
    expect(result.map(({ kind, units }) => [kind, units])).toEqual([
      ['reserve', 3],
      ['reserve', 1],
      ['reserve', 1],
    ]);
    expect(new Set(result.map((intent) => intent.key)).size).toBe(3);
    expect(decidePlanningUnitAccounting(input)).toEqual(result);
    expect(
      decidePlanningUnitAccounting({ ...input, rewrites: input.rewrites.slice(0, 1) })[1]?.key,
    ).toBe(result[1]?.key);
  });

  it('settles once after a verified receipt for the latest draft', () => {
    const terminal = {
      kind: 'receipt' as const,
      scope,
      draftVersion: 'draft-3',
      receiptId: 'receipt',
      verified: true as const,
    };
    const result = decidePlanningUnitAccounting({ ...input, terminal });
    expect(result.at(-1)).toMatchObject({ kind: 'settle', units: 5 });
    expect(decidePlanningUnitAccounting({ ...input, terminal })).toEqual(result);
    expect(
      decidePlanningUnitAccounting({
        ...input,
        terminal: { ...terminal, receiptId: 'another' },
      }).at(-1)?.key,
    ).toBe(result.at(-1)?.key);
  });

  it('releases the full reservation on abandonment', () => {
    const terminal = { kind: 'abandoned' as const, scope };
    expect(decidePlanningUnitAccounting({ ...input, terminal }).at(-1)).toMatchObject({
      kind: 'release',
      units: 5,
    });
  });

  it('rejects stale, unverified and cross-session records', () => {
    const receipt = {
      kind: 'receipt' as const,
      scope,
      draftVersion: 'draft-3',
      receiptId: 'receipt',
      verified: true as const,
    };
    for (const terminal of [
      { ...receipt, draftVersion: 'draft-2' },
      { ...receipt, scope: { ...scope, sessionKey: 'other' } },
      { ...receipt, verified: false },
      { kind: 'abandoned' as const, scope: { ...scope, tenantId: 'other' } },
    ]) {
      expect(() =>
        decidePlanningUnitAccounting({ ...input, terminal } as PlanningAccountingInput),
      ).toThrow();
    }
    expect(() =>
      decidePlanningUnitAccounting({
        ...input,
        rewrites: [{ scope: { ...scope, repositoryId: 'other' }, draftVersion: 'draft-2' }],
      }),
    ).toThrow();
  });

  it('rejects invalid inputs and arithmetic overflow', () => {
    for (const quoteUnits of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
      expect(() => decidePlanningUnitAccounting({ ...input, quoteUnits })).toThrow();
    }
    expect(() => decidePlanningUnitAccounting({ ...input, initialDraftVersion: '' })).toThrow();
    expect(() =>
      decidePlanningUnitAccounting({ ...input, rewrites: [{ scope, draftVersion: 'draft-1' }] }),
    ).toThrow();
  });

  it('uses collision-free scoped intent keys', () => {
    const a = decidePlanningUnitAccounting({
      ...input,
      scope: { ...scope, tenantId: 'a:b', repositoryId: 'c' },
      rewrites: [],
    });
    const b = decidePlanningUnitAccounting({
      ...input,
      scope: { ...scope, tenantId: 'a', repositoryId: 'b:c' },
      rewrites: [],
    });
    expect(a[0]?.key).not.toBe(b[0]?.key);
  });
});
