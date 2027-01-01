import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_MAP_KEY_FIT_VERSION,
  compareLogConsumerMapKeyFit,
  type LogConsumerMapKeyFitInventory,
  type LogMapKeyDomain,
  type LogProducerMapField,
} from '../src/log-consumer-map-key-fit.js';

const inventory = (
  version: string,
  events: LogConsumerMapKeyFitInventory['contract']['events'],
  complete = true,
): LogConsumerMapKeyFitInventory => ({ complete, contract: { version, events } });

const finite = (...keys: string[]): LogMapKeyDomain => ({ kind: 'finite', keys });
const unrestricted: LogMapKeyDomain = { kind: 'unrestricted' };

const field = (
  path: readonly string[],
  keys: LogMapKeyDomain | null,
  presence: 'required' | 'optional' = 'required',
): LogProducerMapField => ({ path, presence, keys });

const event = (name: string, fields: readonly LogProducerMapField[], complete = true) => ({
  name,
  complete,
  fields,
});

const consumer = (
  eventName: string,
  path: readonly string[],
  allowedKeys: readonly string[],
  schemaVersion = 'v1',
  id = `reader-${eventName}-${path.join('-')}-${schemaVersion}`,
) => ({
  id,
  schemaVersion,
  requirements: [{ event: eventName, path, allowedKeys }],
});

describe('log consumer map key fit', () => {
  it('identifies newly permitted keys outside the consumer allowlist', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1.0', [event('request', [field(['attrs'], finite('region', 'tier'))])]),
      after: inventory('2.0', [
        event('request', [field(['attrs'], finite('region', 'tier', 'tenant', 'debug'))]),
      ]),
      consumers: [consumer('request', ['attrs'], ['region', 'tier'])],
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      beforeVersion: '1.0',
      afterVersion: '2.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        expect.objectContaining({
          code: 'unexpected-key',
          state: 'newly-incompatible',
          event: 'request',
          path: ['attrs'],
          schemaVersion: 'v1',
          key: 'debug',
        }),
        expect.objectContaining({
          code: 'unexpected-key',
          state: 'newly-incompatible',
          event: 'request',
          path: ['attrs'],
          schemaVersion: 'v1',
          key: 'tenant',
        }),
      ],
    });
  });

  it('flags a change from a compatible finite set to an explicitly unrestricted domain', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1.0', [event('request', [field(['attrs'], finite('region'))])]),
      after: inventory('2.0', [event('request', [field(['attrs'], unrestricted)])]),
      consumers: [consumer('request', ['attrs'], ['region', 'tier'])],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unrestricted-domain',
        state: 'newly-incompatible',
        event: 'request',
        path: ['attrs'],
      }),
    ]);
  });

  it('preserves already incompatible domains as existing-mismatch', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1', [
        event('request', [
          field(['finite_to_finite'], finite('allowed', 'legacy')),
          field(['finite_to_open'], finite('allowed', 'legacy')),
          field(['open_to_open'], unrestricted),
          field(['open_to_finite'], unrestricted),
        ]),
      ]),
      after: inventory('2', [
        event('request', [
          field(['finite_to_finite'], finite('allowed', 'legacy', 'added')),
          field(['finite_to_open'], unrestricted),
          field(['open_to_open'], unrestricted),
          field(['open_to_finite'], finite('allowed', 'legacy')),
        ]),
      ]),
      consumers: [
        consumer('request', ['finite_to_finite'], ['allowed']),
        consumer('request', ['finite_to_open'], ['allowed']),
        consumer('request', ['open_to_open'], ['allowed']),
        consumer('request', ['open_to_finite'], ['allowed']),
      ],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unexpected-key',
        path: ['finite_to_finite'],
        key: 'added',
        state: 'newly-incompatible',
      }),
      expect.objectContaining({
        code: 'unexpected-key',
        path: ['finite_to_finite'],
        key: 'legacy',
        state: 'existing-mismatch',
      }),
      expect.objectContaining({
        code: 'unrestricted-domain',
        path: ['finite_to_open'],
        state: 'existing-mismatch',
      }),
      expect.objectContaining({
        code: 'unexpected-key',
        path: ['open_to_finite'],
        key: 'legacy',
        state: 'existing-mismatch',
      }),
      expect.objectContaining({
        code: 'unrestricted-domain',
        path: ['open_to_open'],
        state: 'existing-mismatch',
      }),
    ]);
  });

  it('treats key removal and narrowing to an allowed finite set as compatible', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1', [
        event('request', [
          field(['removed'], finite('allowed', 'extra')),
          field(['narrowed'], unrestricted),
        ]),
      ]),
      after: inventory('2', [
        event('request', [field(['removed'], finite('allowed')), field(['narrowed'], finite())]),
      ]),
      consumers: [
        consumer('request', ['removed'], ['allowed']),
        consumer('request', ['narrowed'], ['allowed']),
      ],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores key ordering differences for unchanged sets and sorts diagnostics deterministically', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1', [
        event('request', [
          field(['same'], finite('z_key', 'a_key')),
          field(['drift'], finite('ok')),
        ]),
      ]),
      after: inventory('2', [
        event('request', [
          field(['same'], finite('a_key', 'z_key')),
          field(['drift'], finite('z_bad', 'a_bad', 'ok')),
        ]),
      ]),
      consumers: [
        consumer('request', ['same'], ['z_key', 'a_key']),
        consumer('request', ['drift'], ['ok']),
      ],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics.map((d) => ('key' in d ? d.key : d.code))).toEqual([
      'a_bad',
      'z_bad',
    ]);
  });

  it('preserves unknown key domains as distinct from unrestricted', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1', [
        event('request', [
          field(['unknown_after'], finite('a')),
          field(['unknown_before'], null),
          field(['open'], finite('a')),
        ]),
      ]),
      after: inventory('2', [
        event('request', [
          field(['unknown_after'], null),
          field(['unknown_before'], finite('a')),
          field(['open'], unrestricted),
        ]),
      ]),
      consumers: [
        consumer('request', ['unknown_after'], ['a']),
        consumer('request', ['unknown_before'], ['a']),
        consumer('request', ['open'], ['a']),
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unrestricted-domain',
        path: ['open'],
        state: 'newly-incompatible',
      }),
      expect.objectContaining({ code: 'missing-observation', path: ['unknown_after'] }),
      expect.objectContaining({ code: 'missing-observation', path: ['unknown_before'] }),
    ]);
  });

  it('separates event identity, schema version, and dotted literal path segments', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1', [
        event('ev_a', [
          field(['meta', 'http.route'], finite('a')),
          field(['meta', 'http', 'route'], finite('a')),
        ]),
        event('ev_b', [field(['meta', 'http.route'], finite('a'))]),
      ]),
      after: inventory('2', [
        event('ev_a', [
          field(['meta', 'http.route'], finite('a', 'extra')),
          field(['meta', 'http', 'route'], finite('a')),
        ]),
        event('ev_b', [field(['meta', 'http.route'], finite('a'))]),
      ]),
      consumers: [
        consumer('ev_a', ['meta', 'http.route'], ['a'], 'v2', 'reader-v2'),
        consumer('ev_a', ['meta', 'http.route'], ['a'], 'v1', 'reader-v1'),
        consumer('ev_a', ['meta', 'http', 'route'], ['a'], 'v1', 'reader-nested'),
        consumer('ev_b', ['meta', 'http.route'], ['a'], 'v1', 'reader-evb'),
      ],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unexpected-key',
        event: 'ev_a',
        path: ['meta', 'http.route'],
        consumerId: 'reader-v1',
        schemaVersion: 'v1',
        key: 'extra',
      }),
      expect.objectContaining({
        code: 'unexpected-key',
        event: 'ev_a',
        path: ['meta', 'http.route'],
        consumerId: 'reader-v2',
        schemaVersion: 'v2',
        key: 'extra',
      }),
    ]);
  });

  it('keeps complete events comparable when other events or inventories are incomplete', () => {
    const result = compareLogConsumerMapKeyFit({
      before: inventory('1', [event('complete_ev', [field(['attrs'], finite('a'))])], true),
      after: inventory(
        '2',
        [
          event('complete_ev', [field(['attrs'], finite('a', 'b'))]),
          event('partial_ev', [], false),
        ],
        false,
      ),
      consumers: [
        consumer('complete_ev', ['attrs'], ['a']),
        consumer('partial_ev', ['attrs'], ['a']),
        consumer('absent_ev', ['attrs'], ['a']),
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'incomplete-event', event: 'absent_ev' }),
      expect.objectContaining({
        code: 'unexpected-key',
        event: 'complete_ev',
        key: 'b',
        state: 'newly-incompatible',
      }),
      expect.objectContaining({ code: 'incomplete-event', event: 'partial_ev' }),
    ]);
  });

  it('rejects duplicate declarations and invalid inputs including wildcard patterns', () => {
    // Duplicate event
    expect(() =>
      compareLogConsumerMapKeyFit({
        before: inventory('1', [event('dup', []), event('dup', [])]),
        after: inventory('2', []),
        consumers: [],
      }),
    ).toThrow('invalid input');

    // Duplicate field path in an event
    expect(() =>
      compareLogConsumerMapKeyFit({
        before: inventory('1', [
          event('ev', [field(['attrs'], finite('a')), field(['attrs'], finite('b'))]),
        ]),
        after: inventory('2', []),
        consumers: [],
      }),
    ).toThrow('invalid input');

    // Duplicate key in producer finite domain
    expect(() =>
      compareLogConsumerMapKeyFit({
        before: inventory('1', [event('ev', [field(['attrs'], finite('a', 'a'))])]),
        after: inventory('2', []),
        consumers: [],
      }),
    ).toThrow('invalid input');

    // Duplicate key in consumer allowlist
    expect(() =>
      compareLogConsumerMapKeyFit({
        before: inventory('1', []),
        after: inventory('2', []),
        consumers: [consumer('ev', ['attrs'], ['a', 'a'])],
      }),
    ).toThrow('invalid input');

    // Duplicate consumer id
    expect(() =>
      compareLogConsumerMapKeyFit({
        before: inventory('1', []),
        after: inventory('2', []),
        consumers: [
          consumer('ev', ['attrs'], ['a'], 'v1', 'same-id'),
          consumer('ev', ['other'], ['a'], 'v2', 'same-id'),
        ],
      }),
    ).toThrow('invalid input');

    // Duplicate requirement in a consumer
    expect(() =>
      compareLogConsumerMapKeyFit({
        before: inventory('1', []),
        after: inventory('2', []),
        consumers: [
          {
            id: 'c1',
            schemaVersion: 'v1',
            requirements: [
              { event: 'ev', path: ['attrs'], allowedKeys: ['a'] },
              { event: 'ev', path: ['attrs'], allowedKeys: ['b'] },
            ],
          },
        ],
      }),
    ).toThrow('invalid input');

    // Wildcard / pattern key rejected
    expect(() =>
      compareLogConsumerMapKeyFit({
        before: inventory('1', [event('ev', [field(['attrs'], finite('http_*'))])]),
        after: inventory('2', []),
        consumers: [],
      }),
    ).toThrow('invalid input');

    expect(LOG_CONSUMER_MAP_KEY_FIT_VERSION).toBe('1.0.0');
  });
});
