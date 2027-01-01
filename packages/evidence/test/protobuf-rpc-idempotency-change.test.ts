import { describe, expect, it } from 'vitest';
import {
  diffProtobufRpcIdempotencyChanges,
  type ProtobufIdempotencyInventory,
  type ProtobufIdempotencyLevel,
} from '../src/protobuf-rpc-idempotency-change.js';

const method = (
  name: string,
  idempotencyLevel?: 'IDEMPOTENCY_UNKNOWN' | 'IDEMPOTENT' | 'NO_SIDE_EFFECTS',
  source?: { file: string; line: number },
) => ({
  name,
  requestType: 'acme.v1.Request',
  responseType: 'acme.v1.Response',
  ...(idempotencyLevel === undefined ? {} : { idempotencyLevel }),
  ...(source ? { source } : {}),
});
const service = (fullName: string, methods: ReturnType<typeof method>[]) => ({ fullName, methods });
const inventory = (
  services: ReturnType<typeof service>[],
  options: ProtobufIdempotencyInventory['methods'],
  status: 'complete' | 'incomplete' | 'unknown' = 'complete',
) => ({
  status,
  services,
  idempotency: { status, methods: options },
});
const observation = (
  fullName: string,
  methodName: string,
  idempotencyLevel?: ProtobufIdempotencyLevel,
  source?: { file: string; line: number },
) => ({
  fullName,
  methodName,
  ...(idempotencyLevel === undefined ? {} : { idempotencyLevel }),
  ...(source ? { source } : {}),
});

describe('protobuf rpc idempotency change', () => {
  it('reports guarantee downgrades by full method identity and preserves sources despite signature edits', () => {
    const before = inventory(
      [
        service('acme.v1.Svc', [method('Call', 'NO_SIDE_EFFECTS')]),
        service('beta.v1.Svc', [method('Call', 'IDEMPOTENT')]),
      ],
      [
        observation('acme.v1.Svc', 'Call', 'NO_SIDE_EFFECTS', { file: 'proto/a.proto', line: 4 }),
        observation('beta.v1.Svc', 'Call', 'IDEMPOTENT'),
      ],
    );
    const after = inventory(
      [
        service('acme.v1.Svc', [
          {
            ...method('Call', 'IDEMPOTENT', { file: 'proto/a.proto', line: 9 }),
            requestType: 'acme.v2.Request',
          },
        ]),
        service('beta.v1.Svc', [method('Call', 'IDEMPOTENCY_UNKNOWN')]),
      ],
      [
        observation('acme.v1.Svc', 'Call', 'IDEMPOTENT', { file: 'proto/a.proto', line: 9 }),
        observation('beta.v1.Svc', 'Call', 'IDEMPOTENCY_UNKNOWN'),
      ],
    );
    expect(diffProtobufRpcIdempotencyChanges({ before, after }).diagnostics).toEqual([
      {
        code: 'idempotency-guarantee-lost',
        fullName: 'acme.v1.Svc',
        methodName: 'Call',
        beforeLevel: 'NO_SIDE_EFFECTS',
        afterLevel: 'IDEMPOTENT',
        beforeSource: { file: 'proto/a.proto', line: 4 },
        afterSource: { file: 'proto/a.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'idempotency-guarantee-lost',
        fullName: 'beta.v1.Svc',
        methodName: 'Call',
        beforeLevel: 'IDEMPOTENT',
        afterLevel: 'IDEMPOTENCY_UNKNOWN',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats omitted options as unknown in complete descriptors but as unobserved in partial inventories', () => {
    const before = inventory(
      [service('acme.v1.Svc', [method('Call', 'IDEMPOTENT')])],
      [observation('acme.v1.Svc', 'Call', 'IDEMPOTENT')],
    );
    const completeAfter = inventory([service('acme.v1.Svc', [method('Call')])], []);
    expect(
      diffProtobufRpcIdempotencyChanges({ before, after: completeAfter }).diagnostics[0]
        ?.afterLevel,
    ).toBe('IDEMPOTENCY_UNKNOWN');
    const partialAfter = inventory([service('acme.v1.Svc', [method('Call')])], [], 'incomplete');
    const partialResult = diffProtobufRpcIdempotencyChanges({ before, after: partialAfter });
    expect(partialResult.status).toBe('inconclusive');
    expect(partialResult.diagnostics).toEqual([]);

    const incompleteServiceAfter = {
      ...inventory([service('acme.v1.Svc', [method('Call')])], []),
      services: [{ ...service('acme.v1.Svc', [method('Call')]), incomplete: true }],
    };
    const serviceResult = diffProtobufRpcIdempotencyChanges({
      before,
      after: incompleteServiceAfter,
    });
    expect(serviceResult.status).toBe('inconclusive');
    expect(serviceResult.diagnostics).toEqual([]);
  });

  it('ignores added guarantees, removed services, and emits deterministic results for reordered inputs', () => {
    const before = inventory(
      [
        service('z.v1.Svc', [method('Keep')]),
        service('a.v1.Svc', [method('Upgrade', 'IDEMPOTENT')]),
      ],
      [observation('a.v1.Svc', 'Upgrade', 'IDEMPOTENT')],
    );
    const after = inventory(
      [
        service('a.v1.Svc', [method('Upgrade', 'NO_SIDE_EFFECTS')]),
        service('z.v1.Svc', [method('Keep', 'NO_SIDE_EFFECTS')]),
      ],
      [
        observation('a.v1.Svc', 'Upgrade', 'NO_SIDE_EFFECTS'),
        observation('z.v1.Svc', 'Keep', 'NO_SIDE_EFFECTS'),
      ],
    );
    const result = diffProtobufRpcIdempotencyChanges({ before, after });
    expect(result.diagnostics).toEqual([]);
    const reordered = inventory(
      [...after.services].reverse(),
      [...after.idempotency.methods].reverse(),
    );
    expect(diffProtobufRpcIdempotencyChanges({ before, after: reordered })).toEqual(result);

    const removed = diffProtobufRpcIdempotencyChanges({
      before: inventory(
        [service('gone.v1.Svc', [method('Call', 'NO_SIDE_EFFECTS')])],
        [observation('gone.v1.Svc', 'Call', 'NO_SIDE_EFFECTS')],
      ),
      after: inventory([], []),
    });
    expect(removed.diagnostics).toEqual([]);
  });

  it('rejects duplicate identities and invalid levels', () => {
    const rpc = [service('acme.v1.Svc', [method('Call')])];
    expect(() =>
      diffProtobufRpcIdempotencyChanges({
        before: inventory(rpc, [
          observation('acme.v1.Svc', 'Call'),
          observation('acme.v1.Svc', 'Call'),
        ]),
        after: inventory(rpc, []),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      diffProtobufRpcIdempotencyChanges({
        before: inventory(rpc, [
          observation('acme.v1.Svc', 'Call', 'MAYBE' as ProtobufIdempotencyLevel),
        ]),
        after: inventory(rpc, []),
      }),
    ).toThrow('invalid normalized input');
  });
});
