import { describe, expect, it } from 'vitest';
import {
  LOG_FIELD_REQUIREDNESS_VERSION,
  compareLogFieldRequiredness,
  type LogFieldRequirednessInventory,
  type LogFieldProducer,
} from '../src/log-field-requiredness.js';

const inv = (
  version: string,
  fields: LogFieldRequirednessInventory['contract']['events'][number]['fields'],
  complete = true,
): LogFieldRequirednessInventory => ({
  complete,
  contract: { version, events: [{ name: 'orders.created', fields }] },
});
const f = (
  name: string,
  required: boolean,
  type: 'string' | 'number' | 'boolean' | 'object' = 'string',
  properties?: LogFieldRequirednessInventory['contract']['events'][number]['fields'],
) => ({ name, required, type, ...(properties ? { properties } : {}) });
const consumer = (
  fields: LogFieldRequirednessInventory['contract']['events'][number]['fields'],
  version: string,
) => inv(version, fields);

describe('log field requiredness', () => {
  it('finds newly required paths still optional in bound producers across producer versions', () => {
    const producers: LogFieldProducer[] = [
      {
        identity: 'checkout',
        bindings: ['orders.created'],
        inventory: inv('1.0', [f('email', false)]),
      },
      {
        identity: 'checkout',
        bindings: ['orders.created'],
        inventory: inv('2.0', [f('email', true)]),
      },
      {
        identity: 'batch',
        bindings: ['orders.created'],
        inventory: inv('1.0', [f('email', false)]),
      },
    ];
    const result = compareLogFieldRequiredness({
      beforeConsumer: consumer([f('email', false)], 'c1'),
      afterConsumer: consumer([f('email', true)], 'c2'),
      producers,
    });
    expect(result).toEqual({
      validatorVersion: LOG_FIELD_REQUIREDNESS_VERSION,
      beforeVersion: 'c1',
      afterVersion: 'c2',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'newly-required-field',
          stream: 'orders.created',
          path: ['email'],
          optionalProducers: ['batch', 'checkout'],
          unresolvedProducers: [],
          producerCoverageOmitted: false,
        },
      ],
    });
  });

  it('keeps dotted literal keys separate from nested paths and sorts identities', () => {
    const old = [f('a.b', false), f('a', true, 'object', [f('b', false)])];
    const next = [f('a', true, 'object', [f('b', true)]), f('a.b', true)];
    const result = compareLogFieldRequiredness({
      beforeConsumer: consumer(old, '1'),
      afterConsumer: consumer(next, '2'),
      producers: [
        {
          identity: 'zeta',
          bindings: ['orders.created'],
          inventory: inv('1', [f('a.b', false), f('a', true, 'object', [f('b', false)])]),
        },
        {
          identity: 'alpha',
          bindings: ['orders.created'],
          inventory: inv('1', [f('a.b', false), f('a', true, 'object', [f('b', false)])]),
        },
      ],
    });
    expect(result.diagnostics.map((d) => [d.path, d.optionalProducers])).toEqual([
      [
        ['a', 'b'],
        ['alpha', 'zeta'],
      ],
      [['a.b'], ['alpha', 'zeta']],
    ]);
  });

  it('does not report simultaneous producer tightening; marks omitted and unknown coverage distinctly', () => {
    const before = consumer([f('id', false)], '1');
    const after = consumer([f('id', true)], '2');
    const tightened = compareLogFieldRequiredness({
      beforeConsumer: before,
      afterConsumer: after,
      producers: [
        {
          identity: 'producer',
          bindings: ['orders.created'],
          inventory: inv('p2', [f('id', true)]),
        },
      ],
    });
    expect(tightened.diagnostics[0]).toMatchObject({
      optionalProducers: [],
      unresolvedProducers: [],
      producerCoverageOmitted: false,
    });
    const omitted = compareLogFieldRequiredness({
      beforeConsumer: before,
      afterConsumer: after,
      producers: [],
    });
    expect(omitted.diagnostics[0]).toMatchObject({
      producerCoverageOmitted: true,
      unresolvedProducers: [],
    });
    const unresolved = compareLogFieldRequiredness({
      beforeConsumer: before,
      afterConsumer: after,
      producers: [
        { identity: 'producer', bindings: ['orders.created'], inventory: inv('p1', [], false) },
      ],
    });
    expect(unresolved.diagnostics[0]).toMatchObject({
      producerCoverageOmitted: false,
      unresolvedProducers: ['producer'],
    });
  });

  it('rejects duplicate producer contracts and duplicate field names', () => {
    const producer: LogFieldProducer = {
      identity: 'p',
      bindings: ['orders.created'],
      inventory: inv('1', [f('id', false)]),
    };
    expect(() =>
      compareLogFieldRequiredness({
        beforeConsumer: consumer([f('id', false)], '1'),
        afterConsumer: consumer([f('id', true)], '2'),
        producers: [producer, producer],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareLogFieldRequiredness({
        beforeConsumer: consumer([f('id', false), f('id', true)], '1'),
        afterConsumer: consumer([f('id', true)], '2'),
        producers: [],
      }),
    ).toThrow('invalid input');
  });
});
