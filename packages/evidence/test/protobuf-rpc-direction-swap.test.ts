import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectProtobufRpcDirectionSwaps,
  PROTOBUF_RPC_DIRECTION_SWAP_VERSION,
  type ProtobufInventory,
  type ProtobufRpcDirectionSwapDiagnostic,
  type ProtobufServiceInventory,
} from '../src/protobuf-rpc-direction-swap.js';

type SwapLabel = Extract<ProtobufRpcDirectionSwapDiagnostic, { code: 'direction-swap' }>;
type ConflictLabel = Extract<ProtobufRpcDirectionSwapDiagnostic, { code: 'changed-field-type' }>;

type CorpusReplay = {
  id: string;
  beforeRpcs: ProtobufServiceInventory;
  afterRpcs: ProtobufServiceInventory;
  beforeMessages: ProtobufInventory;
  afterMessages: ProtobufInventory;
  expectedSwaps: Omit<SwapLabel, 'code'>[];
  expectedConflicts: Omit<ConflictLabel, 'code'>[];
  uncertain?: string;
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  externalFloors: { status: string; note: string };
  replays: CorpusReplay[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/protobuf-rpc-direction-swap-v1/corpus.json',
    import.meta.url,
  ),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('protobuf-rpc-direction-swap-v1');
  expect(corpus.externalFloors.status).toBe('open');
  return corpus;
}

function reverseRpcInventory(inventory: ProtobufServiceInventory): ProtobufServiceInventory {
  return {
    ...inventory,
    services: [...inventory.services].reverse().map((service) => ({
      ...service,
      methods: [...service.methods].reverse(),
    })),
  };
}

function reverseMessageInventory(inventory: ProtobufInventory): ProtobufInventory {
  return {
    ...inventory,
    messages: [...inventory.messages].reverse().map((message) => ({
      ...message,
      fields: [...message.fields].reverse(),
    })),
  };
}

function swapKey(item: Omit<SwapLabel, 'code'>): string {
  return JSON.stringify([
    item.fullName,
    item.methodName,
    item.beforeRequestType,
    item.afterRequestType,
    item.beforeResponseType,
    item.afterResponseType,
    item.beforeSource ?? null,
    item.afterSource ?? null,
    item.wireIncompatible,
    item.evidenceLevel,
  ]);
}

function conflictKey(item: Omit<ConflictLabel, 'code'>): string {
  return JSON.stringify([
    item.fullName,
    item.methodName,
    item.direction,
    item.beforeMessageType,
    item.afterMessageType,
    item.fieldNumber,
    item.beforeName,
    item.afterName,
    item.beforeType,
    item.afterType,
    item.beforeMethodSource ?? null,
    item.afterMethodSource ?? null,
    item.beforeFieldSource ?? null,
    item.afterFieldSource ?? null,
    item.evidenceLevel,
  ]);
}

function scoreKeys(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const entry of actual) {
    const index = remaining.indexOf(entry);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

const stripSwap = (d: SwapLabel): Omit<SwapLabel, 'code'> => ({
  fullName: d.fullName,
  methodName: d.methodName,
  beforeRequestType: d.beforeRequestType,
  afterRequestType: d.afterRequestType,
  beforeResponseType: d.beforeResponseType,
  afterResponseType: d.afterResponseType,
  ...(d.beforeSource ? { beforeSource: d.beforeSource } : {}),
  ...(d.afterSource ? { afterSource: d.afterSource } : {}),
  wireIncompatible: d.wireIncompatible,
  evidenceLevel: d.evidenceLevel,
});

const stripConflict = (d: ConflictLabel): Omit<ConflictLabel, 'code'> => ({
  fullName: d.fullName,
  methodName: d.methodName,
  direction: d.direction,
  beforeMessageType: d.beforeMessageType,
  afterMessageType: d.afterMessageType,
  fieldNumber: d.fieldNumber,
  beforeName: d.beforeName,
  afterName: d.afterName,
  beforeType: d.beforeType,
  afterType: d.afterType,
  ...(d.beforeMethodSource ? { beforeMethodSource: d.beforeMethodSource } : {}),
  ...(d.afterMethodSource ? { afterMethodSource: d.afterMethodSource } : {}),
  ...(d.beforeFieldSource ? { beforeFieldSource: d.beforeFieldSource } : {}),
  ...(d.afterFieldSource ? { afterFieldSource: d.afterFieldSource } : {}),
  evidenceLevel: d.evidenceLevel,
});

describe('detectProtobufRpcDirectionSwaps', () => {
  it('detects a proven swap with field type conflicts and retains method and field sources', () => {
    const result = detectProtobufRpcDirectionSwaps({
      beforeRpcs: {
        status: 'complete',
        services: [
          {
            fullName: 'acme.v1.OrderService',
            methods: [
              {
                name: 'Submit',
                requestType: 'acme.v1.Payload',
                responseType: 'beta.v1.Payload',
                source: { file: 'proto/order.proto', line: 10 },
              },
            ],
          },
          {
            fullName: 'beta.v1.OrderService',
            methods: [
              {
                name: 'Submit',
                requestType: 'beta.v1.Payload',
                responseType: 'acme.v1.Payload',
                source: { file: 'proto/beta/order.proto', line: 8 },
              },
            ],
          },
        ],
      },
      afterRpcs: {
        status: 'complete',
        services: [
          {
            fullName: 'acme.v1.OrderService',
            methods: [
              {
                name: 'Submit',
                requestType: 'beta.v1.Payload',
                responseType: 'acme.v1.Payload',
                source: { file: 'proto/order.proto', line: 14 },
              },
            ],
          },
          {
            fullName: 'beta.v1.OrderService',
            methods: [
              {
                name: 'Submit',
                requestType: 'beta.v1.Payload',
                responseType: 'acme.v1.Payload',
                source: { file: 'proto/beta/order.proto', line: 8 },
              },
            ],
          },
        ],
      },
      beforeMessages: {
        status: 'complete',
        messages: [
          {
            fullName: 'acme.v1.Payload',
            fields: [
              {
                number: 1,
                name: 'id',
                type: 'string',
                source: { file: 'proto/acme/payload.proto', line: 3 },
              },
            ],
          },
          {
            fullName: 'beta.v1.Payload',
            fields: [
              {
                number: 1,
                name: 'code',
                type: 'int32',
                source: { file: 'proto/beta/payload.proto', line: 4 },
              },
            ],
          },
        ],
      },
      afterMessages: {
        status: 'complete',
        messages: [
          {
            fullName: 'acme.v1.Payload',
            fields: [
              {
                number: 1,
                name: 'id',
                type: 'string',
                source: { file: 'proto/acme/payload.proto', line: 3 },
              },
            ],
          },
          {
            fullName: 'beta.v1.Payload',
            fields: [
              {
                number: 1,
                name: 'code',
                type: 'int32',
                source: { file: 'proto/beta/payload.proto', line: 4 },
              },
            ],
          },
        ],
      },
    });

    expect(result.validatorVersion).toBe(PROTOBUF_RPC_DIRECTION_SWAP_VERSION);
    expect(result.status).toBe('compared');
    expect(result.swaps).toHaveLength(1);
    expect(result.swaps[0]).toMatchObject({
      fullName: 'acme.v1.OrderService',
      methodName: 'Submit',
      wireIncompatible: false,
      evidenceLevel: 'static_tool',
      directions: {
        request: {
          direction: 'request',
          beforeMessageType: 'acme.v1.Payload',
          afterMessageType: 'beta.v1.Payload',
          comparisonStatus: 'verified',
          conflictingFieldNumbers: [1],
        },
        response: {
          direction: 'response',
          beforeMessageType: 'beta.v1.Payload',
          afterMessageType: 'acme.v1.Payload',
          comparisonStatus: 'verified',
          conflictingFieldNumbers: [1],
        },
      },
    });
    expect(result.diagnostics).toContainEqual({
      code: 'changed-field-type',
      fullName: 'acme.v1.OrderService',
      methodName: 'Submit',
      direction: 'request',
      beforeMessageType: 'acme.v1.Payload',
      afterMessageType: 'beta.v1.Payload',
      fieldNumber: 1,
      beforeName: 'id',
      afterName: 'code',
      beforeType: 'string',
      afterType: 'int32',
      beforeMethodSource: { file: 'proto/order.proto', line: 10 },
      afterMethodSource: { file: 'proto/order.proto', line: 14 },
      beforeFieldSource: { file: 'proto/acme/payload.proto', line: 3 },
      afterFieldSource: { file: 'proto/beta/payload.proto', line: 4 },
      evidenceLevel: 'static_tool',
    });
  });

  it('distinguishes a verified swap with zero conflicts from missing or incomplete message inventories', () => {
    const baseRpcs: ProtobufServiceInventory = {
      status: 'complete',
      services: [
        {
          fullName: 'acme.v1.PingService',
          methods: [{ name: 'Exchange', requestType: 'acme.v1.A', responseType: 'acme.v1.B' }],
        },
      ],
    };
    const swappedRpcs: ProtobufServiceInventory = {
      status: 'complete',
      services: [
        {
          fullName: 'acme.v1.PingService',
          methods: [{ name: 'Exchange', requestType: 'acme.v1.B', responseType: 'acme.v1.A' }],
        },
      ],
    };

    const verified = detectProtobufRpcDirectionSwaps({
      beforeRpcs: baseRpcs,
      afterRpcs: swappedRpcs,
      beforeMessages: {
        status: 'complete',
        messages: [
          { fullName: 'acme.v1.A', fields: [{ number: 1, name: 'x', type: 'string' }] },
          { fullName: 'acme.v1.B', fields: [{ number: 1, name: 'y', type: 'string' }] },
        ],
      },
      afterMessages: {
        status: 'complete',
        messages: [
          { fullName: 'acme.v1.A', fields: [{ number: 1, name: 'x', type: 'string' }] },
          { fullName: 'acme.v1.B', fields: [{ number: 1, name: 'y', type: 'string' }] },
        ],
      },
    });

    expect(verified.status).toBe('compared');
    expect(verified.swaps[0]?.directions.request).toMatchObject({
      comparisonStatus: 'verified',
      conflictingFieldNumbers: [],
    });
    expect(verified.swaps[0]?.directions.response).toMatchObject({
      comparisonStatus: 'verified',
      conflictingFieldNumbers: [],
    });

    const missing = detectProtobufRpcDirectionSwaps({
      beforeRpcs: baseRpcs,
      afterRpcs: swappedRpcs,
      beforeMessages: {
        status: 'complete',
        messages: [{ fullName: 'acme.v1.A', fields: [{ number: 1, name: 'x', type: 'string' }] }],
      },
      afterMessages: {
        status: 'complete',
        messages: [{ fullName: 'acme.v1.A', fields: [{ number: 1, name: 'x', type: 'string' }] }],
      },
    });

    expect(missing.status).toBe('inconclusive');
    expect(missing.swaps[0]?.directions.request.comparisonStatus).toBe('inconclusive');
    expect(missing.swaps[0]?.directions.response.comparisonStatus).toBe('inconclusive');
    expect(missing.diagnostics).toContainEqual({
      code: 'message-missing',
      fullName: 'acme.v1.PingService',
      methodName: 'Exchange',
      direction: 'request',
      messageType: 'acme.v1.B',
      side: 'after',
      evidenceLevel: 'static_tool',
    });

    const incompleteMsg = detectProtobufRpcDirectionSwaps({
      beforeRpcs: baseRpcs,
      afterRpcs: swappedRpcs,
      beforeMessages: {
        status: 'complete',
        messages: [
          { fullName: 'acme.v1.A', fields: [{ number: 1, name: 'x', type: 'string' }] },
          {
            fullName: 'acme.v1.B',
            fields: [],
            incomplete: true,
            source: { file: 'proto/b.proto', line: 1 },
          },
        ],
      },
      afterMessages: {
        status: 'complete',
        messages: [
          { fullName: 'acme.v1.A', fields: [{ number: 1, name: 'x', type: 'string' }] },
          { fullName: 'acme.v1.B', fields: [{ number: 1, name: 'y', type: 'string' }] },
        ],
      },
    });

    expect(incompleteMsg.status).toBe('inconclusive');
    expect(incompleteMsg.swaps[0]?.directions.response.comparisonStatus).toBe('inconclusive');
    expect(incompleteMsg.diagnostics).toContainEqual({
      code: 'incomplete-message',
      fullName: 'acme.v1.PingService',
      methodName: 'Exchange',
      direction: 'response',
      messageType: 'acme.v1.B',
      side: 'before',
      source: { file: 'proto/b.proto', line: 1 },
      evidenceLevel: 'static_tool',
    });
  });

  it('ignores streaming changes without a swap and identical request/response types', () => {
    const result = detectProtobufRpcDirectionSwaps({
      beforeRpcs: {
        status: 'complete',
        services: [
          {
            fullName: 'acme.v1.StreamService',
            methods: [
              {
                name: 'Watch',
                requestType: 'acme.v1.Req',
                responseType: 'acme.v1.Res',
                clientStreaming: false,
                serverStreaming: false,
              },
              {
                name: 'Echo',
                requestType: 'acme.v1.Same',
                responseType: 'acme.v1.Same',
              },
            ],
          },
        ],
      },
      afterRpcs: {
        status: 'complete',
        services: [
          {
            fullName: 'acme.v1.StreamService',
            methods: [
              {
                name: 'Watch',
                requestType: 'acme.v1.Req',
                responseType: 'acme.v1.Res',
                clientStreaming: true,
                serverStreaming: true,
              },
              {
                name: 'Echo',
                requestType: 'acme.v1.Same',
                responseType: 'acme.v1.Same',
              },
            ],
          },
        ],
      },
      beforeMessages: { status: 'complete', messages: [] },
      afterMessages: { status: 'complete', messages: [] },
    });

    expect(result.status).toBe('compared');
    expect(result.swaps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles a simultaneous swap and field edit in only one direction', () => {
    const result = detectProtobufRpcDirectionSwaps({
      beforeRpcs: {
        status: 'complete',
        services: [
          {
            fullName: 'acme.v1.SyncService',
            methods: [{ name: 'Push', requestType: 'acme.v1.In', responseType: 'acme.v1.Out' }],
          },
        ],
      },
      afterRpcs: {
        status: 'complete',
        services: [
          {
            fullName: 'acme.v1.SyncService',
            methods: [{ name: 'Push', requestType: 'acme.v1.Out', responseType: 'acme.v1.In' }],
          },
        ],
      },
      beforeMessages: {
        status: 'complete',
        messages: [
          { fullName: 'acme.v1.In', fields: [{ number: 1, name: 'v', type: 'string' }] },
          { fullName: 'acme.v1.Out', fields: [{ number: 1, name: 'v', type: 'string' }] },
        ],
      },
      afterMessages: {
        status: 'complete',
        messages: [
          { fullName: 'acme.v1.In', fields: [{ number: 1, name: 'v', type: 'string' }] },
          { fullName: 'acme.v1.Out', fields: [{ number: 1, name: 'v', type: 'int64' }] },
        ],
      },
    });

    expect(result.status).toBe('compared');
    expect(result.swaps[0]?.directions.request.conflictingFieldNumbers).toEqual([1]);
    expect(result.swaps[0]?.directions.response.conflictingFieldNumbers).toEqual([]);
  });

  it('rejects duplicate definitions and non-object inputs', () => {
    expect(() =>
      detectProtobufRpcDirectionSwaps(
        null as unknown as Parameters<typeof detectProtobufRpcDirectionSwaps>[0],
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectProtobufRpcDirectionSwaps({
        beforeRpcs: {
          status: 'complete',
          services: [
            {
              fullName: 'acme.v1.S',
              methods: [{ name: 'M', requestType: 'A', responseType: 'B' }],
            },
            {
              fullName: 'acme.v1.S',
              methods: [{ name: 'M', requestType: 'A', responseType: 'B' }],
            },
          ],
        },
        afterRpcs: { status: 'complete', services: [] },
        beforeMessages: { status: 'complete', messages: [] },
        afterMessages: { status: 'complete', messages: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectProtobufRpcDirectionSwaps({
        beforeRpcs: {
          status: 'complete',
          services: [
            {
              fullName: 'acme.v1.S',
              methods: [
                { name: 'M', requestType: 'A', responseType: 'B' },
                { name: 'M', requestType: 'A', responseType: 'B' },
              ],
            },
          ],
        },
        afterRpcs: { status: 'complete', services: [] },
        beforeMessages: { status: 'complete', messages: [] },
        afterMessages: { status: 'complete', messages: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectProtobufRpcDirectionSwaps({
        beforeRpcs: { status: 'complete', services: [] },
        afterRpcs: { status: 'complete', services: [] },
        beforeMessages: {
          status: 'complete',
          messages: [
            { fullName: 'acme.v1.A', fields: [] },
            { fullName: 'acme.v1.A', fields: [] },
          ],
        },
        afterMessages: { status: 'complete', messages: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectProtobufRpcDirectionSwaps({
        beforeRpcs: { status: 'complete', services: [] },
        afterRpcs: { status: 'complete', services: [] },
        beforeMessages: {
          status: 'complete',
          messages: [
            {
              fullName: 'acme.v1.A',
              fields: [
                { number: 1, name: 'x', type: 'string' },
                { number: 1, name: 'y', type: 'int32' },
              ],
            },
          ],
        },
        afterMessages: { status: 'complete', messages: [] },
      }),
    ).toThrow('invalid normalized input');
  });

  it('produces identical output for reordered inventories', () => {
    const corpus = loadCorpus();
    const item = corpus.replays.find(({ id }) => id === 'seeded-swap-with-conflicts')!;
    const normal = detectProtobufRpcDirectionSwaps({
      beforeRpcs: item.beforeRpcs,
      afterRpcs: item.afterRpcs,
      beforeMessages: item.beforeMessages,
      afterMessages: item.afterMessages,
    });
    const reordered = detectProtobufRpcDirectionSwaps({
      beforeRpcs: reverseRpcInventory(item.beforeRpcs),
      afterRpcs: reverseRpcInventory(item.afterRpcs),
      beforeMessages: reverseMessageInventory(item.beforeMessages),
      afterMessages: reverseMessageInventory(item.afterMessages),
    });
    expect(reordered).toEqual(normal);
  });

  it('propagates incomplete and unknown RPC inventory diagnostics', () => {
    const result = detectProtobufRpcDirectionSwaps({
      beforeRpcs: { status: 'unknown', services: [] },
      afterRpcs: {
        status: 'complete',
        services: [{ fullName: 'acme.v1.S', methods: [], incomplete: true }],
      },
      beforeMessages: { status: 'incomplete', messages: [] },
      afterMessages: { status: 'unknown', messages: [] },
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual({
      code: 'inventory-unknown',
      inventoryKind: 'rpc',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toContainEqual({
      code: 'inventory-incomplete',
      inventoryKind: 'message',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toContainEqual({
      code: 'inventory-unknown',
      inventoryKind: 'message',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
  });

  it('replays corpus fixture and scores local precision and recall separately from uncertain cases', () => {
    const corpus = loadCorpus();
    const scoredReplays = corpus.replays.filter(({ uncertain }) => !uncertain);
    const uncertainReplays = corpus.replays.filter(({ uncertain }) => Boolean(uncertain));

    const expectedSwapKeys: string[] = [];
    const actualSwapKeys: string[] = [];
    const expectedConflictKeys: string[] = [];
    const actualConflictKeys: string[] = [];

    for (const item of scoredReplays) {
      const result = detectProtobufRpcDirectionSwaps({
        beforeRpcs: item.beforeRpcs,
        afterRpcs: item.afterRpcs,
        beforeMessages: item.beforeMessages,
        afterMessages: item.afterMessages,
      });
      expect(result.status, item.id).toBe('compared');

      const swaps = result.diagnostics
        .filter((d): d is SwapLabel => d.code === 'direction-swap')
        .map(stripSwap);
      const conflicts = result.diagnostics
        .filter((d): d is ConflictLabel => d.code === 'changed-field-type')
        .map(stripConflict);

      expectedSwapKeys.push(...item.expectedSwaps.map(swapKey));
      actualSwapKeys.push(...swaps.map(swapKey));
      expectedConflictKeys.push(...item.expectedConflicts.map(conflictKey));
      actualConflictKeys.push(...conflicts.map(conflictKey));

      expect(
        detectProtobufRpcDirectionSwaps({
          beforeRpcs: reverseRpcInventory(item.beforeRpcs),
          afterRpcs: reverseRpcInventory(item.afterRpcs),
          beforeMessages: reverseMessageInventory(item.beforeMessages),
          afterMessages: reverseMessageInventory(item.afterMessages),
        }),
      ).toEqual(result);
    }

    expect(scoreKeys(expectedSwapKeys, actualSwapKeys)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(scoreKeys(expectedConflictKeys, actualConflictKeys)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });

    for (const item of uncertainReplays) {
      const result = detectProtobufRpcDirectionSwaps({
        beforeRpcs: item.beforeRpcs,
        afterRpcs: item.afterRpcs,
        beforeMessages: item.beforeMessages,
        afterMessages: item.afterMessages,
      });
      expect(result.status, item.id).toBe('inconclusive');
      expect(item.expectedSwaps).toEqual([]);
      expect(item.expectedConflicts).toEqual([]);
    }

    // Verify the scorer catches a perturbed label one-to-one.
    const perturbedConflicts = expectedConflictKeys.map((entry, index) =>
      index === 0 ? entry.replace('"request"', '"response"') : entry,
    );
    expect(scoreKeys(perturbedConflicts, actualConflictKeys)).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
