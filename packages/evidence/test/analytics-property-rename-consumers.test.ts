import { describe, expect, it } from 'vitest';
import {
  compareAnalyticsPropertyRenameConsumers,
  type AnalyticsPropertyInventory,
} from '../src/analytics-property-rename-consumers.js';

const inventory = (
  version: string,
  events: AnalyticsPropertyInventory['events'],
  complete = true,
) => ({ complete, inventory: { version, events } });
const projection = (
  consumer: string,
  event: string,
  field: string,
  acceptedNames: string[],
  version = '1',
) => ({ consumer, version, event, fields: [{ field, acceptedNames }] });

describe('analytics property rename consumers', () => {
  it('supports additive dual write followed by removal and reports names that matched before', () => {
    const dualWrite = inventory('2', [{ event: 'signup', properties: ['accountId', 'userId'] }]);
    const before = inventory('1', [{ event: 'signup', properties: ['accountId'] }]);
    const after = inventory('3', [{ event: 'signup', properties: ['userId'] }]);
    const consumer = projection('legacy-dashboard', 'signup', 'subject', ['accountId', 'userId']);
    expect(
      compareAnalyticsPropertyRenameConsumers({ before, after: dualWrite, consumers: [consumer] })
        .losses,
    ).toEqual([]);
    expect(
      compareAnalyticsPropertyRenameConsumers({ before: dualWrite, after, consumers: [consumer] })
        .losses,
    ).toEqual([]);
    const oldOnly = projection('old-reader', 'signup', 'subject', ['accountId']);
    expect(
      compareAnalyticsPropertyRenameConsumers({ before: dualWrite, after, consumers: [oldOnly] })
        .losses,
    ).toEqual([
      expect.objectContaining({ consumer: 'old-reader', previouslyMatchingNames: ['accountId'] }),
    ]);
  });

  it('keeps a migrated consumer and same-named fields on separate events independent', () => {
    const before = inventory('1', [
      { event: 'signup', properties: ['oldId'] },
      { event: 'purchase', properties: ['oldId'] },
    ]);
    const after = inventory('2', [
      { event: 'signup', properties: ['newId'] },
      { event: 'purchase', properties: ['newId'] },
    ]);
    const result = compareAnalyticsPropertyRenameConsumers({
      before,
      after,
      consumers: [
        projection('migrated', 'signup', 'subject', ['newId']),
        projection('old-signup', 'signup', 'subject', ['oldId']),
        projection('old-purchase', 'purchase', 'subject', ['oldId']),
      ],
    });
    expect(
      result.losses.map(({ consumer, event, field, previouslyMatchingNames }) => ({
        consumer,
        event,
        field,
        previouslyMatchingNames,
      })),
    ).toEqual([
      {
        consumer: 'old-purchase',
        event: 'purchase',
        field: 'subject',
        previouslyMatchingNames: ['oldId'],
      },
      {
        consumer: 'old-signup',
        event: 'signup',
        field: 'subject',
        previouslyMatchingNames: ['oldId'],
      },
    ]);
  });

  it('does not infer absence from an incomplete producer inventory', () => {
    const result = compareAnalyticsPropertyRenameConsumers({
      before: inventory('1', [{ event: 'signup', properties: ['oldId'] }]),
      after: inventory('2', [], false),
      consumers: [projection('reader', 'signup', 'subject', ['oldId'])],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'incomplete-inventory', side: 'after', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('reports unresolved producer events and sorts output regardless of input order', () => {
    const before = inventory('1', [
      { event: 'zeta', properties: ['old'] },
      { event: 'alpha', properties: ['old'] },
    ]);
    const after = inventory('2', [
      { event: 'zeta', properties: ['new'] },
      { event: 'alpha', properties: ['new'] },
    ]);
    const consumers = [
      projection('z-reader', 'zeta', 'x', ['old']),
      projection('a-reader', 'alpha', 'x', ['old']),
    ];
    const one = compareAnalyticsPropertyRenameConsumers({ before, after, consumers });
    const two = compareAnalyticsPropertyRenameConsumers({
      before: inventory('1', [...before.inventory.events].reverse()),
      after: inventory('2', [...after.inventory.events].reverse()),
      consumers: [...consumers].reverse(),
    });
    expect(two).toEqual(one);
    const unresolved = compareAnalyticsPropertyRenameConsumers({
      before,
      after: inventory('3', [{ event: 'zeta', properties: ['new'] }]),
      consumers,
    });
    expect(unresolved.status).toBe('inconclusive');
    expect(unresolved.diagnostics).toContainEqual({
      code: 'unresolved-producer-event',
      event: 'alpha',
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects malformed and duplicate normalized inputs', () => {
    const base = {
      before: inventory('1', [{ event: 'signup', properties: ['id'] }]),
      after: inventory('2', [{ event: 'signup', properties: ['id'] }]),
      consumers: [projection('reader', 'signup', 'subject', ['id'])],
    };
    expect(() =>
      compareAnalyticsPropertyRenameConsumers({
        ...base,
        before: inventory('1', [{ event: 'bad name', properties: [] }]),
      }),
    ).toThrow();
    expect(() =>
      compareAnalyticsPropertyRenameConsumers({
        ...base,
        consumers: [
          projection('reader', 'signup', 'x', ['id']),
          projection('reader', 'signup', 'y', ['id']),
        ],
      }),
    ).toThrow();
    expect(() =>
      compareAnalyticsPropertyRenameConsumers({
        ...base,
        consumers: [projection('reader', 'signup', 'x', [])],
      }),
    ).toThrow();
  });
});
