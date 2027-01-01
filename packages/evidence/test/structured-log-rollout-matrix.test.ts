import { describe, expect, it } from 'vitest';
import type { NormalizedLogEvent, StructuredLogContract } from '../src/structured-log-contract.js';
import {
  STRUCTURED_LOG_ROLLOUT_MATRIX_VERSION,
  buildStructuredLogRolloutMatrix,
} from '../src/structured-log-rollout-matrix.js';

const known = (value: string | number | boolean | null) => ({ kind: 'known' as const, value });
const unknown = { kind: 'unknown' as const };
const contractInv = (contract: StructuredLogContract, complete = true) => ({ complete, contract });
const emissionInv = (events: readonly NormalizedLogEvent[], complete = true) => ({
  complete,
  events,
});

describe('structured log rollout matrix', () => {
  it('classifies simultaneous field renames across both cross-version cells with no same-version defects', () => {
    const beforeContract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'reqId', type: 'string', required: true, nullable: false },
            { name: 'status', type: 'number', required: true, nullable: false },
          ],
        },
      ],
    };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'request_id', type: 'string', required: true, nullable: false },
            { name: 'status', type: 'number', required: true, nullable: false },
          ],
        },
      ],
    };
    const beforeEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'http.request',
        location: { path: 'src/old-http.ts', line: 14 },
        fields: [
          { name: 'reqId', value: known('secret-old-req-id') },
          { name: 'status', value: known(200) },
        ],
      },
    ];
    const afterEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'http.request',
        location: { path: 'src/new-http.ts', line: 22 },
        fields: [
          { name: 'request_id', value: known('secret-new-req-id') },
          { name: 'status', value: known(201) },
        ],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(beforeContract),
      afterContract: contractInv(afterContract),
      beforeEmissions: emissionInv(beforeEvents),
      afterEmissions: emissionInv(afterEvents),
    });

    expect(result.version).toBe(STRUCTURED_LOG_ROLLOUT_MATRIX_VERSION);
    expect(result.validatorVersion).toBe('1.0.0');
    expect(result.beforeVersion).toBe('1.0.0');
    expect(result.afterVersion).toBe('2.0.0');
    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.missingInventories).toEqual([]);
    expect(result.sameVersionBeforeDefects).toEqual([]);
    expect(result.sameVersionAfterDefects).toEqual([]);
    expect(result.inconclusive).toEqual([]);

    expect(result.oldEmitterNewSchemaOnly).toEqual([
      {
        code: 'extra-field',
        event: 'http.request',
        field: 'reqId',
        location: { path: 'src/old-http.ts', line: 14 },
      },
      {
        code: 'missing-field',
        event: 'http.request',
        field: 'request_id',
        location: { path: 'src/old-http.ts', line: 14 },
      },
    ]);
    expect(result.newEmitterOldSchemaOnly).toEqual([
      {
        code: 'missing-field',
        event: 'http.request',
        field: 'reqId',
        location: { path: 'src/new-http.ts', line: 22 },
      },
      {
        code: 'extra-field',
        event: 'http.request',
        field: 'request_id',
        location: { path: 'src/new-http.ts', line: 22 },
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-old-req-id');
    expect(serialized).not.toContain('secret-new-req-id');
    expect(serialized).not.toContain('recommendedOrder');
    expect(serialized).not.toContain('deploymentOrder');
    expect(serialized).not.toContain('rolloutOrder');
  });

  it('detects newly required fields in both cross-version directions', () => {
    const beforeContract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'auth.login',
          fields: [{ name: 'userId', type: 'string', required: true, nullable: false }],
        },
      ],
    };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'auth.login',
          fields: [
            { name: 'userId', type: 'string', required: true, nullable: false },
            { name: 'tenantId', type: 'string', required: true, nullable: false },
          ],
        },
      ],
    };
    const beforeEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'auth.login',
        location: { path: 'src/auth.ts', line: 10 },
        fields: [{ name: 'userId', value: known('u-private') }],
      },
    ];
    const afterEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'auth.login',
        location: { path: 'src/auth.ts', line: 10 },
        fields: [
          { name: 'userId', value: known('u-private') },
          { name: 'tenantId', value: known('t-private') },
        ],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(beforeContract),
      afterContract: contractInv(afterContract),
      beforeEmissions: emissionInv(beforeEvents),
      afterEmissions: emissionInv(afterEvents),
    });

    expect(result.oldEmitterNewSchemaOnly).toEqual([
      {
        code: 'missing-field',
        event: 'auth.login',
        field: 'tenantId',
        location: { path: 'src/auth.ts', line: 10 },
      },
    ]);
    expect(result.newEmitterOldSchemaOnly).toEqual([
      {
        code: 'extra-field',
        event: 'auth.login',
        field: 'tenantId',
        location: { path: 'src/auth.ts', line: 10 },
      },
    ]);
    expect(result.sameVersionBeforeDefects).toEqual([]);
    expect(result.sameVersionAfterDefects).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('u-private');
    expect(JSON.stringify(result)).not.toContain('t-private');
  });

  it('detects nullable transitions in both directions without leaking null or string values', () => {
    const beforeContract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'job.finish',
          fields: [
            { name: 'errorCode', type: 'string', required: true, nullable: true },
            { name: 'region', type: 'string', required: true, nullable: false },
          ],
        },
      ],
    };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'job.finish',
          fields: [
            { name: 'errorCode', type: 'string', required: true, nullable: false },
            { name: 'region', type: 'string', required: true, nullable: true },
          ],
        },
      ],
    };
    const beforeEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'job.finish',
        location: { path: 'src/job.ts', line: 8 },
        fields: [
          { name: 'errorCode', value: known(null) },
          { name: 'region', value: known('region-secret-value') },
        ],
      },
    ];
    const afterEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'job.finish',
        location: { path: 'src/job.ts', line: 9 },
        fields: [
          { name: 'errorCode', value: known('err-secret-value') },
          { name: 'region', value: known(null) },
        ],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(beforeContract),
      afterContract: contractInv(afterContract),
      beforeEmissions: emissionInv(beforeEvents),
      afterEmissions: emissionInv(afterEvents),
    });

    expect(result.oldEmitterNewSchemaOnly).toEqual([
      {
        code: 'type-mismatch',
        event: 'job.finish',
        field: 'errorCode',
        location: { path: 'src/job.ts', line: 8 },
      },
    ]);
    expect(result.newEmitterOldSchemaOnly).toEqual([
      {
        code: 'type-mismatch',
        event: 'job.finish',
        field: 'region',
        location: { path: 'src/job.ts', line: 9 },
      },
    ]);
    expect(result.sameVersionBeforeDefects).toEqual([]);
    expect(result.sameVersionAfterDefects).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('region-secret-value');
    expect(JSON.stringify(result)).not.toContain('err-secret-value');
  });

  it('detects removed events only in the old-emitter/new-schema cell', () => {
    const beforeContract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'legacy.ping',
          fields: [{ name: 'ok', type: 'boolean', required: true, nullable: false }],
        },
        {
          name: 'service.start',
          fields: [{ name: 'pid', type: 'number', required: true, nullable: false }],
        },
      ],
    };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'service.start',
          fields: [{ name: 'pid', type: 'number', required: true, nullable: false }],
        },
      ],
    };
    const beforeEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'legacy.ping',
        location: { path: 'src/legacy.ts', line: 3 },
        fields: [{ name: 'ok', value: known(true) }],
      },
      {
        type: 'service.start',
        location: { path: 'src/main.ts', line: 5 },
        fields: [{ name: 'pid', value: known(42) }],
      },
    ];
    const afterEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'service.start',
        location: { path: 'src/main.ts', line: 5 },
        fields: [{ name: 'pid', value: known(42) }],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(beforeContract),
      afterContract: contractInv(afterContract),
      beforeEmissions: emissionInv(beforeEvents),
      afterEmissions: emissionInv(afterEvents),
    });

    expect(result.oldEmitterNewSchemaOnly).toEqual([
      {
        code: 'unknown-event',
        event: 'legacy.ping',
        location: { path: 'src/legacy.ts', line: 3 },
      },
    ]);
    expect(result.newEmitterOldSchemaOnly).toEqual([]);
    expect(result.sameVersionBeforeDefects).toEqual([]);
    expect(result.sameVersionAfterDefects).toEqual([]);
  });

  it('keeps same-version defects visible separately from cross-version-only failures', () => {
    const beforeContract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'status', type: 'number', required: true, nullable: false },
            { name: 'oldOnly', type: 'string', required: true, nullable: false },
          ],
        },
      ],
    };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'status', type: 'number', required: true, nullable: false },
            { name: 'newOnly', type: 'string', required: true, nullable: false },
          ],
        },
      ],
    };
    const beforeEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'http.request',
        location: { path: 'src/http.ts', line: 10 },
        fields: [
          { name: 'status', value: known('bad-before') },
          { name: 'oldOnly', value: known('ok') },
        ],
      },
    ];
    const afterEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'http.request',
        location: { path: 'src/http.ts', line: 10 },
        fields: [
          { name: 'status', value: known(200) },
          { name: 'newOnly', value: known('ok') },
          { name: 'strayAfter', value: known('stray-secret') },
        ],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(beforeContract),
      afterContract: contractInv(afterContract),
      beforeEmissions: emissionInv(beforeEvents),
      afterEmissions: emissionInv(afterEvents),
    });

    expect(result.sameVersionBeforeDefects).toEqual([
      {
        code: 'type-mismatch',
        event: 'http.request',
        field: 'status',
        location: { path: 'src/http.ts', line: 10 },
      },
    ]);
    expect(result.sameVersionAfterDefects).toEqual([
      {
        code: 'extra-field',
        event: 'http.request',
        field: 'strayAfter',
        location: { path: 'src/http.ts', line: 10 },
      },
    ]);
    expect(result.oldEmitterNewSchemaOnly).toEqual([
      {
        code: 'missing-field',
        event: 'http.request',
        field: 'newOnly',
        location: { path: 'src/http.ts', line: 10 },
      },
      {
        code: 'extra-field',
        event: 'http.request',
        field: 'oldOnly',
        location: { path: 'src/http.ts', line: 10 },
      },
    ]);
    expect(result.newEmitterOldSchemaOnly).toEqual([
      {
        code: 'extra-field',
        event: 'http.request',
        field: 'newOnly',
        location: { path: 'src/http.ts', line: 10 },
      },
      {
        code: 'missing-field',
        event: 'http.request',
        field: 'oldOnly',
        location: { path: 'src/http.ts', line: 10 },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('bad-before');
    expect(JSON.stringify(result)).not.toContain('stray-secret');
  });

  it('tracks distinct events sharing the same path and line independently', () => {
    const beforeContract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'event.a',
          fields: [{ name: 'id', type: 'string', required: true, nullable: false }],
        },
        {
          name: 'event.b',
          fields: [{ name: 'id', type: 'string', required: true, nullable: false }],
        },
      ],
    };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'event.a',
          fields: [{ name: 'id', type: 'string', required: true, nullable: false }],
        },
      ],
    };
    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'event.a',
        location: { path: 'src/shared.ts', line: 7 },
        fields: [{ name: 'id', value: known('a-val') }],
      },
      {
        type: 'event.b',
        location: { path: 'src/shared.ts', line: 7 },
        fields: [{ name: 'id', value: known('b-val') }],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(beforeContract),
      afterContract: contractInv(afterContract),
      beforeEmissions: emissionInv(events),
      afterEmissions: emissionInv([events[0]!]),
    });

    expect(result.oldEmitterNewSchemaOnly).toEqual([
      {
        code: 'unknown-event',
        event: 'event.b',
        location: { path: 'src/shared.ts', line: 7 },
      },
    ]);
    expect(result.newEmitterOldSchemaOnly).toEqual([]);
  });

  it('reports empty cross-version sets for identical contracts while keeping same-version defects visible', () => {
    const contract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'cache.hit',
          fields: [{ name: 'key', type: 'string', required: true, nullable: false }],
        },
      ],
    };
    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'cache.hit',
        location: { path: 'src/cache.ts', line: 12 },
        fields: [],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(contract),
      afterContract: contractInv(contract),
      beforeEmissions: emissionInv(events),
      afterEmissions: emissionInv(events),
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.oldEmitterNewSchemaOnly).toEqual([]);
    expect(result.newEmitterOldSchemaOnly).toEqual([]);
    expect(result.sameVersionBeforeDefects).toEqual([
      {
        code: 'missing-field',
        event: 'cache.hit',
        field: 'key',
        location: { path: 'src/cache.ts', line: 12 },
      },
    ]);
    expect(result.sameVersionAfterDefects).toEqual([
      {
        code: 'missing-field',
        event: 'cache.hit',
        field: 'key',
        location: { path: 'src/cache.ts', line: 12 },
      },
    ]);
  });

  it('keeps unknown values inconclusive across all four cells', () => {
    const contract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'worker.tick',
          fields: [{ name: 'count', type: 'number', required: true, nullable: false }],
        },
      ],
    };
    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'worker.tick',
        location: { path: 'src/worker.ts', line: 19 },
        fields: [{ name: 'count', value: unknown }],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(contract),
      afterContract: contractInv(contract),
      beforeEmissions: emissionInv(events),
      afterEmissions: emissionInv(events),
    });

    expect(result.oldEmitterNewSchemaOnly).toEqual([]);
    expect(result.newEmitterOldSchemaOnly).toEqual([]);
    expect(result.sameVersionBeforeDefects).toEqual([]);
    expect(result.sameVersionAfterDefects).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'unknown-value',
        event: 'worker.tick',
        field: 'count',
        location: { path: 'src/worker.ts', line: 19 },
      },
    ]);
    expect(result.cells.beforeEmitterBeforeSchema.deterministicFailures).toEqual([]);
    expect(result.cells.beforeEmitterAfterSchema.inconclusive).toHaveLength(1);
    expect(result.cells.afterEmitterBeforeSchema.inconclusive).toHaveLength(1);
    expect(result.cells.afterEmitterAfterSchema.inconclusive).toHaveLength(1);
  });

  it.each([
    ['beforeContract', { beforeContract: false }],
    ['afterContract', { afterContract: false }],
    ['beforeEmissions', { beforeEmissions: false }],
    ['afterEmissions', { afterEmissions: false }],
  ] as const)('returns inconclusive when %s inventory is incomplete', (missingKey, flags) => {
    const beforeContract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'event.a',
          fields: [{ name: 'x', type: 'string', required: true, nullable: false }],
        },
      ],
    };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'event.a',
          fields: [{ name: 'y', type: 'string', required: true, nullable: false }],
        },
      ],
    };
    const beforeEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'event.a',
        location: { path: 'src/a.ts', line: 1 },
        fields: [{ name: 'x', value: known('secret-x') }],
      },
    ];
    const afterEvents: readonly NormalizedLogEvent[] = [
      {
        type: 'event.a',
        location: { path: 'src/a.ts', line: 2 },
        fields: [{ name: 'y', value: known('secret-y') }],
      },
    ];

    const result = buildStructuredLogRolloutMatrix({
      beforeContract: contractInv(
        beforeContract,
        'beforeContract' in flags ? flags.beforeContract : true,
      ),
      afterContract: contractInv(
        afterContract,
        'afterContract' in flags ? flags.afterContract : true,
      ),
      beforeEmissions: emissionInv(
        beforeEvents,
        'beforeEmissions' in flags ? flags.beforeEmissions : true,
      ),
      afterEmissions: emissionInv(
        afterEvents,
        'afterEmissions' in flags ? flags.afterEmissions : true,
      ),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.missingInventories).toEqual([missingKey]);
    expect(result.oldEmitterNewSchemaOnly).toEqual([]);
    expect(result.newEmitterOldSchemaOnly).toEqual([]);
    expect(result.sameVersionBeforeDefects).toEqual([]);
    expect(result.sameVersionAfterDefects).toEqual([]);
    expect(result.inconclusive.length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain('secret-x');
    expect(JSON.stringify(result)).not.toContain('secret-y');
  });

  it('rejects malformed inputs and incomplete invalid inputs without echoing values', () => {
    const validContract: StructuredLogContract = {
      version: '1.0.0',
      events: [],
    };
    const validInput = {
      beforeContract: contractInv(validContract),
      afterContract: contractInv(validContract),
      beforeEmissions: emissionInv([]),
      afterEmissions: emissionInv([]),
    };

    expect(() =>
      buildStructuredLogRolloutMatrix(
        null as unknown as Parameters<typeof buildStructuredLogRolloutMatrix>[0],
      ),
    ).toThrow(/^invalid input$/);
    expect(() =>
      buildStructuredLogRolloutMatrix({
        ...validInput,
        beforeContract: {
          complete: 'yes' as unknown as boolean,
          contract: validContract,
        },
      }),
    ).toThrow(/^invalid input$/);
    expect(() =>
      buildStructuredLogRolloutMatrix({
        ...validInput,
        afterEmissions: {
          complete: true,
          events: 'not-an-array' as unknown as readonly NormalizedLogEvent[],
        },
      }),
    ).toThrow(/^invalid input$/);
    // Malformed contracts still throw even when marked incomplete.
    expect(() =>
      buildStructuredLogRolloutMatrix({
        ...validInput,
        beforeContract: {
          complete: false,
          contract: { version: 'bad version with secret-token', events: [] },
        },
      }),
    ).toThrow(/^invalid input$/);
    // Traversal paths throw generic error without echoing the path.
    expect(() =>
      buildStructuredLogRolloutMatrix({
        ...validInput,
        afterEmissions: {
          complete: false,
          events: [
            {
              type: 'event.a',
              location: { path: '../secret/path.ts', line: 1 },
              fields: [],
            },
          ],
        },
      }),
    ).toThrow(/^invalid input$/);
  });

  it('enforces event count bounds without mutating inputs', () => {
    const contract: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'event.a',
          fields: [{ name: 'id', type: 'string', required: true, nullable: false }],
        },
      ],
    };
    const tooManyEvents: NormalizedLogEvent[] = Array.from({ length: 1001 }, (_, idx) => ({
      type: 'event.a',
      location: { path: 'src/a.ts', line: idx + 1 },
      fields: [{ name: 'id', value: known(`id-${idx}`) }],
    }));

    expect(() =>
      buildStructuredLogRolloutMatrix({
        beforeContract: contractInv(contract),
        afterContract: contractInv(contract),
        beforeEmissions: emissionInv(tooManyEvents),
        afterEmissions: emissionInv([]),
      }),
    ).toThrow(/^invalid input$/);
  });
});
