import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_UNIT_FIT_VERSION,
  compareLogConsumerUnitFit,
  type LogUnitConsumer,
  type LogUnitInventory,
  type LogUnitProducerField,
  type LogUnitSourceLocation,
} from '../src/log-consumer-unit-fit.js';

const loc = (path: string, line = 1, column = 1): LogUnitSourceLocation => ({ path, line, column });

const field = (
  path: readonly string[],
  unit: string | undefined,
  location: LogUnitSourceLocation,
  type: LogUnitProducerField['type'] = 'number',
): LogUnitProducerField => ({
  path,
  type,
  ...(unit !== undefined ? { unit } : {}),
  location,
});

const inventory = (
  version: string,
  events: LogUnitInventory['events'],
  complete = true,
): LogUnitInventory => ({
  complete,
  version,
  events,
});

describe('log consumer unit fit', () => {
  it('reports two consumers expecting different units and keeps numeric JSON type mismatches visible', () => {
    const before = inventory('1.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [field(['request', 'duration'], 'ms', loc('src/producer.ts', 12, 5))],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [field(['request', 'duration'], 's', loc('src/producer.ts', 18, 7))],
          },
        ],
      },
    ]);
    const consumers: readonly LogUnitConsumer[] = [
      {
        id: 'slo_burn',
        schemaVersion: 'consumer-1',
        requirements: [
          {
            event: 'http_request',
            path: ['request', 'duration'],
            expectedUnit: 'ms',
            location: loc('src/consumers/slo.ts', 9, 3),
          },
        ],
      },
      {
        id: 'latency_seconds',
        schemaVersion: 'consumer-2',
        requirements: [
          {
            event: 'http_request',
            path: ['request', 'duration'],
            expectedUnit: 's',
            location: loc('src/consumers/latency.ts', 4, 2),
          },
        ],
      },
    ];

    expect(compareLogConsumerUnitFit({ before, after, consumers })).toEqual({
      validatorVersion: LOG_CONSUMER_UNIT_FIT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'unit-mismatch',
          consumerId: 'slo_burn',
          schemaVersion: 'consumer-1',
          event: 'http_request',
          path: ['request', 'duration'],
          variantId: 'default',
          state: 'newly-incompatible',
          producerType: 'number',
          beforeProducerUnit: 'ms',
          afterProducerUnit: 's',
          expectedUnit: 'ms',
          consumerLocation: loc('src/consumers/slo.ts', 9, 3),
          producerLocation: loc('src/producer.ts', 18, 7),
        },
      ],
    });
  });

  it('distinguishes nested paths with similar names using normalized full paths', () => {
    const before = inventory('1.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [
              field(['request', 'duration'], 'ms', loc('src/producer.ts', 10, 4)),
              field(['upstream', 'duration'], 'ms', loc('src/producer.ts', 11, 4)),
              field(['duration'], 'ms', loc('src/producer.ts', 12, 4)),
            ],
          },
        ],
      },
      {
        name: 'grpc_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [field(['request', 'duration'], 'ms', loc('src/grpc.ts', 8, 2))],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [
              field(['request', 'duration'], 'ms', loc('src/producer.ts', 10, 4)),
              field(['upstream', 'duration'], 's', loc('src/producer.ts', 11, 4)),
              field(['duration'], 'us', loc('src/producer.ts', 12, 4)),
            ],
          },
        ],
      },
      {
        name: 'grpc_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [field(['request', 'duration'], 's', loc('src/grpc.ts', 8, 2))],
          },
        ],
      },
    ]);
    const consumers: readonly LogUnitConsumer[] = [
      {
        id: 'http_req_consumer',
        schemaVersion: 'consumer-1',
        requirements: [
          {
            event: 'http_request',
            path: ['request', 'duration'],
            expectedUnit: 'ms',
            location: loc('src/consumers/http.ts', 5, 1),
          },
        ],
      },
      {
        id: 'upstream_consumer',
        schemaVersion: 'consumer-1',
        requirements: [
          {
            event: 'http_request',
            path: ['upstream', 'duration'],
            expectedUnit: 'ms',
            location: loc('src/consumers/upstream.ts', 6, 1),
          },
        ],
      },
    ];

    const result = compareLogConsumerUnitFit({ before, after, consumers });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'unit-mismatch',
        consumerId: 'upstream_consumer',
        schemaVersion: 'consumer-1',
        event: 'http_request',
        path: ['upstream', 'duration'],
        variantId: 'default',
        state: 'newly-incompatible',
        producerType: 'number',
        beforeProducerUnit: 'ms',
        afterProducerUnit: 's',
        expectedUnit: 'ms',
        consumerLocation: loc('src/consumers/upstream.ts', 6, 1),
        producerLocation: loc('src/producer.ts', 11, 4),
      },
    ]);
  });

  it('suppresses a coordinated migration with an explicitly matching converter and reports a repaired conversion', () => {
    const before = inventory('1.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [field(['request', 'duration'], 'ms', loc('src/producer.ts', 10, 4))],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [field(['request', 'duration'], 's', loc('src/producer.ts', 14, 4))],
          },
        ],
      },
    ]);
    const brokenConsumer: LogUnitConsumer = {
      id: 'slo_burn',
      schemaVersion: 'consumer-1',
      requirements: [
        {
          event: 'http_request',
          path: ['request', 'duration'],
          expectedUnit: 'ms',
          conversion: {
            fromUnit: 'us',
            toUnit: 'ms',
            location: loc('src/consumers/slo.ts', 12, 3),
          },
          location: loc('src/consumers/slo.ts', 9, 3),
        },
      ],
    };

    const broken = compareLogConsumerUnitFit({ before, after, consumers: [brokenConsumer] });
    expect(broken.status).toBe('complete');
    expect(broken.diagnostics).toEqual([
      {
        code: 'unit-mismatch',
        consumerId: 'slo_burn',
        schemaVersion: 'consumer-1',
        event: 'http_request',
        path: ['request', 'duration'],
        variantId: 'default',
        state: 'newly-incompatible',
        producerType: 'number',
        beforeProducerUnit: 'ms',
        afterProducerUnit: 's',
        expectedUnit: 'ms',
        consumerLocation: loc('src/consumers/slo.ts', 9, 3),
        producerLocation: loc('src/producer.ts', 14, 4),
        conversion: {
          fromUnit: 'us',
          toUnit: 'ms',
          location: loc('src/consumers/slo.ts', 12, 3),
        },
      },
    ]);

    const repairedConsumer: LogUnitConsumer = {
      id: 'slo_burn',
      schemaVersion: 'consumer-2',
      requirements: [
        {
          event: 'http_request',
          path: ['request', 'duration'],
          expectedUnit: 'ms',
          conversion: {
            fromUnit: 's',
            toUnit: 'ms',
            location: loc('src/consumers/slo.ts', 12, 3),
          },
          location: loc('src/consumers/slo.ts', 9, 3),
        },
      ],
    };

    const repaired = compareLogConsumerUnitFit({ before, after, consumers: [repairedConsumer] });
    expect(repaired).toEqual({
      validatorVersion: LOG_CONSUMER_UNIT_FIT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    });
  });

  it('reports missing producer and consumer units as inconclusive without guessing from field names', () => {
    const before = inventory('1.0.0', [
      {
        name: 'job_run',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [
              field(['latency_ms'], 'ms', loc('src/job.ts', 4, 2)),
              field(['retries'], 'count', loc('src/job.ts', 5, 2)),
            ],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'job_run',
        complete: true,
        variants: [
          {
            id: 'default',
            complete: true,
            fields: [
              field(['latency_ms'], undefined, loc('src/job.ts', 4, 2)),
              field(['retries'], 'count', loc('src/job.ts', 5, 2)),
            ],
          },
        ],
      },
    ]);
    const consumers: readonly LogUnitConsumer[] = [
      {
        id: 'dashboard',
        schemaVersion: 'consumer-1',
        requirements: [
          {
            event: 'job_run',
            path: ['latency_ms'],
            expectedUnit: 'ms',
            location: loc('src/consumers/dashboard.ts', 3, 1),
          },
          {
            event: 'job_run',
            path: ['retries'],
            location: loc('src/consumers/dashboard.ts', 4, 1),
          },
        ],
      },
    ];

    expect(compareLogConsumerUnitFit({ before, after, consumers })).toEqual({
      validatorVersion: LOG_CONSUMER_UNIT_FIT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'missing-producer-unit',
          consumerId: 'dashboard',
          schemaVersion: 'consumer-1',
          event: 'job_run',
          path: ['latency_ms'],
          variantId: 'default',
          consumerLocation: loc('src/consumers/dashboard.ts', 3, 1),
          producerLocation: loc('src/job.ts', 4, 2),
          producerType: 'number',
          expectedUnit: 'ms',
        },
        {
          code: 'missing-consumer-unit',
          consumerId: 'dashboard',
          schemaVersion: 'consumer-1',
          event: 'job_run',
          path: ['retries'],
          variantId: 'default',
          consumerLocation: loc('src/consumers/dashboard.ts', 4, 1),
          producerLocation: loc('src/job.ts', 5, 2),
          producerType: 'number',
          producerUnit: 'count',
        },
      ],
    });
  });

  it('marks incomplete producer variants as inconclusive while still reporting definite mismatches', () => {
    const before = inventory('1.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'fast',
            complete: true,
            fields: [field(['request', 'duration'], 'ms', loc('src/fast.ts', 7, 2))],
          },
          {
            id: 'stream',
            complete: true,
            fields: [field(['request', 'duration'], 'ms', loc('src/stream.ts', 9, 2))],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'http_request',
        complete: true,
        variants: [
          {
            id: 'fast',
            complete: true,
            fields: [field(['request', 'duration'], 's', loc('src/fast.ts', 7, 2))],
          },
          {
            id: 'stream',
            complete: false,
            fields: [],
          },
        ],
      },
    ]);
    const consumers: readonly LogUnitConsumer[] = [
      {
        id: 'slo_burn',
        schemaVersion: 'consumer-1',
        requirements: [
          {
            event: 'http_request',
            path: ['request', 'duration'],
            expectedUnit: 'ms',
            location: loc('src/consumers/slo.ts', 9, 3),
          },
        ],
      },
    ];

    expect(compareLogConsumerUnitFit({ before, after, consumers })).toEqual({
      validatorVersion: LOG_CONSUMER_UNIT_FIT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'unit-mismatch',
          consumerId: 'slo_burn',
          schemaVersion: 'consumer-1',
          event: 'http_request',
          path: ['request', 'duration'],
          variantId: 'fast',
          state: 'newly-incompatible',
          producerType: 'number',
          beforeProducerUnit: 'ms',
          afterProducerUnit: 's',
          expectedUnit: 'ms',
          consumerLocation: loc('src/consumers/slo.ts', 9, 3),
          producerLocation: loc('src/fast.ts', 7, 2),
        },
        {
          code: 'inconclusive',
          reason: 'incomplete-variant',
          consumerId: 'slo_burn',
          schemaVersion: 'consumer-1',
          event: 'http_request',
          path: ['request', 'duration'],
          variantId: 'stream',
        },
      ],
    });
  });

  it('produces deterministic ordering, marks existing mismatches, and ignores non-numeric fields', () => {
    const before = inventory('1.0.0', [
      {
        name: 'metric',
        complete: true,
        variants: [
          {
            id: 'v1',
            complete: true,
            fields: [
              field(['size'], 'MB', loc('src/metric.ts', 2, 1)),
              field(['label'], undefined, loc('src/metric.ts', 3, 1), 'string'),
            ],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'metric',
        complete: true,
        variants: [
          {
            id: 'v1',
            complete: true,
            fields: [
              field(['size'], 'MB', loc('src/metric.ts', 2, 1)),
              field(['label'], undefined, loc('src/metric.ts', 3, 1), 'string'),
            ],
          },
        ],
      },
    ]);
    const c1: LogUnitConsumer = {
      id: 'b_consumer',
      schemaVersion: '1',
      requirements: [
        {
          event: 'metric',
          path: ['size'],
          expectedUnit: 'bytes',
          location: loc('src/b.ts', 1, 1),
        },
      ],
    };
    const c2: LogUnitConsumer = {
      id: 'a_consumer',
      schemaVersion: '1',
      requirements: [
        {
          event: 'metric',
          path: ['size'],
          expectedUnit: 'KB',
          location: loc('src/a.ts', 1, 1),
        },
        {
          event: 'metric',
          path: ['label'],
          expectedUnit: 'bytes',
          location: loc('src/a.ts', 2, 1),
        },
      ],
    };

    const first = compareLogConsumerUnitFit({ before, after, consumers: [c1, c2] });
    const second = compareLogConsumerUnitFit({ before, after, consumers: [c2, c1] });
    expect(first).toEqual(second);
    expect(first.diagnostics.map((item) => item.consumerId)).toEqual(['a_consumer', 'b_consumer']);
    expect(first.diagnostics[0]).toMatchObject({
      code: 'unit-mismatch',
      state: 'existing-mismatch',
      afterProducerUnit: 'MB',
      expectedUnit: 'KB',
    });
  });

  it('rejects malformed input even when an inventory is incomplete and returns inconclusive for partial inventories', () => {
    const valid = inventory('1.0.0', []);
    expect(
      compareLogConsumerUnitFit({
        before: inventory('1.0.0', [], false),
        after: valid,
        consumers: [],
      }),
    ).toEqual({
      validatorVersion: LOG_CONSUMER_UNIT_FIT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '1.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    });

    expect(() =>
      compareLogConsumerUnitFit({
        before: inventory('1.0.0', [], false),
        after: valid,
        consumers: [
          {
            id: 'bad/id',
            schemaVersion: '1.0.0',
            requirements: [],
          },
        ],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareLogConsumerUnitFit({
        before: inventory('1.0.0', [
          {
            name: 'event_a',
            complete: true,
            variants: [
              {
                id: 'v1',
                complete: true,
                fields: [field(['duration'], 'ms', loc('../secret.ts', 1, 1))],
              },
            ],
          },
        ]),
        after: valid,
        consumers: [],
      }),
    ).toThrow('invalid input');
  });
});
