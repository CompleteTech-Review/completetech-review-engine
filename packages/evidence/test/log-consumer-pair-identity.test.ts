import { describe, expect, it } from 'vitest';
import type { StructuredLogContract } from '../src/structured-log-contract.js';
import {
  compareLogConsumerPairIdentity,
  type LogConsumerPairIdentityInput,
} from '../src/log-consumer-pair-identity.js';

const contract = (version: string): StructuredLogContract => ({
  version,
  events: [
    {
      name: 'request',
      fields: [
        { name: 'tenantId', type: 'string', required: true, nullable: false },
        { name: 'requestId', type: 'string', required: true, nullable: false },
      ],
    },
    {
      name: 'request.v2',
      fields: [
        { name: 'tenantId', type: 'string', required: true, nullable: false },
        { name: 'requestId', type: 'string', required: true, nullable: false },
      ],
    },
  ],
});

const base: LogConsumerPairIdentityInput = {
  before: {
    complete: true,
    producerCoverageComplete: true,
    contract: contract('1.0.0'),
    producers: [
      {
        id: 'api',
        revision: 'r1',
        bindings: [
          {
            event: 'request',
            field: 'tenantId',
            sourceId: 'tenant',
            location: { path: 'src/a.ts', line: 10 },
          },
          {
            event: 'request',
            field: 'requestId',
            sourceId: 'request',
            location: { path: 'src/a.ts', line: 11 },
          },
        ],
      },
    ],
  },
  after: {
    complete: true,
    producerCoverageComplete: true,
    contract: contract('2.0.0'),
    producers: [
      {
        id: 'api',
        revision: 'r2',
        bindings: [
          {
            event: 'request',
            field: 'tenantId',
            sourceId: 'tenant',
            location: { path: 'src/b.ts', line: 20 },
          },
          {
            event: 'request',
            field: 'requestId',
            sourceId: 'request',
            location: { path: 'src/b.ts', line: 21 },
          },
        ],
      },
    ],
  },
  consumers: [
    { id: 'lookup', schemaVersion: 'v1', event: 'request', keyFields: ['tenantId', 'requestId'] },
  ],
};

const withAfterBindings = (
  bindings: NonNullable<LogConsumerPairIdentityInput['after']['producers'][number]>['bindings'],
): LogConsumerPairIdentityInput => ({
  ...base,
  after: { ...base.after, producers: [{ id: 'api', revision: 'r2', bindings }] },
});

const pair = {
  consumerId: 'lookup',
  schemaVersion: 'v1',
  event: 'request',
  fields: ['tenantId', 'requestId'],
  beforeLocations: [
    { path: 'src/a.ts', line: 10 },
    { path: 'src/a.ts', line: 11 },
  ],
  afterLocations: [
    { path: 'src/b.ts', line: 20 },
    { path: 'src/b.ts', line: 21 },
  ],
};

describe('log consumer pair identity', () => {
  it('reports a newly collapsed source pair with both locations', () => {
    const result = compareLogConsumerPairIdentity(
      withAfterBindings([
        {
          event: 'request',
          field: 'tenantId',
          sourceId: 'tenant',
          location: { path: 'src/b.ts', line: 20 },
        },
        {
          event: 'request',
          field: 'requestId',
          sourceId: 'tenant',
          location: { path: 'src/b.ts', line: 21 },
        },
      ]),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([pair]);
  });

  it('does not report swapped distinct sources or a legitimate repeated input', () => {
    const swapped = withAfterBindings([
      {
        event: 'request',
        field: 'tenantId',
        sourceId: 'request',
        location: { path: 'src/b.ts', line: 20 },
      },
      {
        event: 'request',
        field: 'requestId',
        sourceId: 'tenant',
        location: { path: 'src/b.ts', line: 21 },
      },
    ]);
    expect(compareLogConsumerPairIdentity(swapped).diagnostics).toEqual([]);

    const alreadyRepeated = {
      ...base,
      before: {
        ...base.before,
        producers: [
          {
            id: 'api',
            revision: 'r1',
            bindings: [
              {
                event: 'request',
                field: 'tenantId',
                sourceId: 'tenant',
                location: { path: 'src/a.ts', line: 10 },
              },
              {
                event: 'request',
                field: 'requestId',
                sourceId: 'tenant',
                location: { path: 'src/a.ts', line: 11 },
              },
            ],
          },
        ],
      },
    };
    expect(compareLogConsumerPairIdentity(alreadyRepeated).diagnostics).toEqual([]);
  });

  it('keeps event versions, unknown bindings, uncovered producers and unrelated consumers separate', () => {
    const differentEvent = {
      ...withAfterBindings([
        {
          event: 'request',
          field: 'tenantId',
          sourceId: 'tenant',
          location: { path: 'src/b.ts', line: 20 },
        },
        {
          event: 'request',
          field: 'requestId',
          sourceId: 'tenant',
          location: { path: 'src/b.ts', line: 21 },
        },
      ]),
      consumers: [
        ...base.consumers,
        {
          id: 'v2-reader',
          schemaVersion: 'v2',
          event: 'request.v2',
          keyFields: ['tenantId', 'requestId'],
        },
        { id: 'single-key', schemaVersion: 'v1', event: 'request', keyFields: ['tenantId'] },
      ],
    };
    expect(compareLogConsumerPairIdentity(differentEvent).diagnostics).toHaveLength(1);

    const unknown = withAfterBindings([
      {
        event: 'request',
        field: 'tenantId',
        sourceId: 'tenant',
        location: { path: 'src/b.ts', line: 20 },
      },
    ]);
    expect(compareLogConsumerPairIdentity(unknown).diagnostics).toEqual([]);

    expect(
      compareLogConsumerPairIdentity({
        ...base,
        after: { ...base.after, producerCoverageComplete: false },
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [] });
  });

  it('rejects malformed consumer key fields and locations', () => {
    expect(() =>
      compareLogConsumerPairIdentity({
        ...base,
        consumers: [
          {
            id: 'bad/id',
            schemaVersion: 'v1',
            event: 'request',
            keyFields: ['tenantId', 'requestId'],
          },
        ],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareLogConsumerPairIdentity(
        withAfterBindings([
          {
            event: 'request',
            field: 'tenantId',
            sourceId: 'tenant',
            location: { path: '../outside.ts', line: 1 },
          },
          {
            event: 'request',
            field: 'requestId',
            sourceId: 'tenant',
            location: { path: 'src/b.ts', line: 21 },
          },
        ]),
      ),
    ).toThrow('invalid input');
  });
});
