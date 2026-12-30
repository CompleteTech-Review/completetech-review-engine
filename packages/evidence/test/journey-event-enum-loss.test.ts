import { describe, expect, it } from 'vitest';
import { compareJourneyEventEnumLoss } from '../src/journey-event-enum-loss.js';

const declaration = (event: string, properties: unknown[], complete = true) => ({
  event,
  complete,
  properties,
});
const property = (name: string, type: string, choices?: string[]) => ({
  name,
  type,
  ...(choices ? { choices } : {}),
});

describe('JourneyWise retained analytics enum loss', () => {
  it('counts removed choices and changed primitive types separately without returning option strings', () => {
    const result = compareJourneyEventEnumLoss(
      [
        declaration('checkout', [
          property('state', 'string', ['ready', 'sent', 'failed']),
          property('amount', 'number'),
        ]),
      ],
      [
        declaration('checkout', [
          property('state', 'string', ['ready']),
          property('amount', 'integer'),
        ]),
      ],
    );
    expect(result.status).toBe('complete');
    expect(result.removedChoiceCount).toBe(2);
    expect(result.changedPrimitiveTypeCount).toBe(1);
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-primitive-type',
        event: 'checkout',
        property: 'amount',
        beforeType: 'number',
        afterType: 'integer',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-string-choices',
        event: 'checkout',
        property: 'state',
        removedChoiceCount: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/ready|sent|failed/);
  });

  it('treats widening and reordered choices as unchanged', () => {
    expect(
      compareJourneyEventEnumLoss(
        [declaration('checkout', [property('state', 'string', ['a', 'b'])])],
        [declaration('checkout', [property('state', 'string', ['c', 'b', 'a'])])],
      ).removedChoiceCount,
    ).toBe(0);
  });

  it('matches properties only within the exact event and normalizes duplicated choices', () => {
    const result = compareJourneyEventEnumLoss(
      [
        declaration('first', [property('state', 'string', ['a', 'a', 'b'])]),
        declaration('second', [property('state', 'string', ['x', 'y'])]),
      ],
      [
        declaration('first', [property('state', 'string', ['a', 'b'])]),
        declaration('second', [property('state', 'string', ['x'])]),
      ],
    );
    expect(result.removedChoiceCount).toBe(1);
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-string-choices',
        event: 'second',
        property: 'state',
        removedChoiceCount: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not establish removal when either retained declaration lacks choices or completeness', () => {
    const baseline = [declaration('checkout', [property('state', 'string', ['a', 'b'])])];
    expect(
      compareJourneyEventEnumLoss(baseline, [
        declaration('checkout', [property('state', 'string')]),
      ]).status,
    ).toBe('inconclusive');
    expect(
      compareJourneyEventEnumLoss(baseline, [
        declaration('checkout', [property('state', 'string', ['a'])], false),
      ]).status,
    ).toBe('inconclusive');
  });

  it('counts events, properties and choices against one shared item limit', () => {
    const withinLimit = Array.from({ length: 5_000 }, (_, index) =>
      declaration(`event${index}`, [property('value', 'number')]),
    );
    expect(compareJourneyEventEnumLoss(withinLimit, withinLimit).status).toBe('complete');

    const overLimit = [...withinLimit, declaration('event5000', [property('value', 'number')])];
    expect(compareJourneyEventEnumLoss(overLimit, overLimit).status).toBe('inconclusive');
  });

  it('accepts 128-character names and rejects longer event or property names', () => {
    const validName = `a${'b'.repeat(127)}`;
    const invalidName = `${validName}b`;
    expect(
      compareJourneyEventEnumLoss(
        [declaration(validName, [property(validName, 'number')])],
        [declaration(validName, [property(validName, 'number')])],
      ).status,
    ).toBe('complete');
    expect(
      compareJourneyEventEnumLoss(
        [declaration(invalidName, [property('value', 'number')])],
        [declaration(invalidName, [property('value', 'number')])],
      ).status,
    ).toBe('inconclusive');
    expect(
      compareJourneyEventEnumLoss(
        [declaration('event', [property(invalidName, 'number')])],
        [declaration('event', [property(invalidName, 'number')])],
      ).status,
    ).toBe('inconclusive');
  });
});
