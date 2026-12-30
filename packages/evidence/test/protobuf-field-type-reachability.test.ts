import { describe, expect, it } from 'vitest';
import {
  traceProtobufFieldTypeReachability,
  type ProtobufReferenceGraph,
  type ProtobufServiceInventory,
} from '../src/protobuf-field-type-reachability.js';

const graph = (
  edges: ProtobufReferenceGraph['edges'],
  status: ProtobufReferenceGraph['status'] = 'complete',
  messageTypes = [...new Set(edges.flatMap(({ fromType, toType }) => [fromType, toType]))],
): ProtobufReferenceGraph => ({ status, messageTypes, edges });

const services = (
  methods: ProtobufServiceInventory['services'][number]['methods'],
): ProtobufServiceInventory => ({
  status: 'complete',
  services: [{ fullName: 'acme.v1.Orders', methods }],
});

const change = (fullName: string, fieldNumber: number) => ({
  code: 'changed-field-type' as const,
  fullName,
  fieldNumber,
  beforeName: 'value',
  afterName: 'value',
  beforeType: 'string',
  afterType: 'bytes',
  evidenceLevel: 'static_tool' as const,
});

const method = (name: string, requestType: string, responseType: string, flags = {}) => ({
  name,
  requestType,
  responseType,
  ...flags,
});

describe('protobuf field type reachability', () => {
  it('traces changed fields to shared retained messages by RPC direction, including streaming methods', () => {
    const result = traceProtobufFieldTypeReachability({
      diagnostics: [change('acme.v1.Shared', 7)],
      graph: graph([
        {
          fromType: 'acme.v1.Request',
          fieldNumber: 2,
          fieldName: 'payload',
          toType: 'acme.v1.Shared',
        },
      ]),
      services: services([
        method('Create', 'acme.v1.Request', 'acme.v1.Shared'),
        method('Watch', 'acme.v1.Empty', 'acme.v1.Shared', { serverStreaming: true }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.impacts).toEqual([
      {
        service: 'acme.v1.Orders',
        method: 'Create',
        direction: 'request',
        changedType: 'acme.v1.Shared',
        fieldNumber: 7,
        path: [
          {
            messageType: 'acme.v1.Request',
            fieldNumber: 2,
            fieldName: 'payload',
            messageTypeTarget: 'acme.v1.Shared',
          },
          {
            messageType: 'acme.v1.Shared',
            fieldNumber: 7,
            fieldName: 'value',
            messageTypeTarget: null,
          },
        ],
        evidenceLevel: 'static_tool',
      },
      {
        service: 'acme.v1.Orders',
        method: 'Create',
        direction: 'response',
        changedType: 'acme.v1.Shared',
        fieldNumber: 7,
        path: [
          {
            messageType: 'acme.v1.Shared',
            fieldNumber: 7,
            fieldName: 'value',
            messageTypeTarget: null,
          },
        ],
        evidenceLevel: 'static_tool',
      },
      {
        service: 'acme.v1.Orders',
        method: 'Watch',
        direction: 'response',
        changedType: 'acme.v1.Shared',
        fieldNumber: 7,
        path: [
          {
            messageType: 'acme.v1.Shared',
            fieldNumber: 7,
            fieldName: 'value',
            messageTypeTarget: null,
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unreachable).toEqual([]);
  });

  it('chooses deterministic shortest paths through nested and recursive graphs', () => {
    const edges = [
      { fromType: 'acme.v1.Root', fieldNumber: 9, fieldName: 'long', toType: 'acme.v1.Branch' },
      { fromType: 'acme.v1.Branch', fieldNumber: 1, fieldName: 'leaf', toType: 'acme.v1.Target' },
      { fromType: 'acme.v1.Root', fieldNumber: 3, fieldName: 'direct', toType: 'acme.v1.Target' },
      { fromType: 'acme.v1.Target', fieldNumber: 4, fieldName: 'next', toType: 'acme.v1.Target' },
    ];
    const result = traceProtobufFieldTypeReachability({
      diagnostics: [change('acme.v1.Target', 8)],
      graph: graph(edges),
      services: services([method('Get', 'acme.v1.Root', 'acme.v1.Empty')]),
    });
    expect(result.impacts[0]?.path.map((step) => step.fieldName)).toEqual(['direct', 'value']);
  });

  it('keeps request-only changes separate from unreachable changes', () => {
    const result = traceProtobufFieldTypeReachability({
      diagnostics: [change('acme.v1.Input', 1), change('acme.v1.Orphan', 2)],
      graph: graph([]),
      services: services([method('Put', 'acme.v1.Input', 'acme.v1.Output')]),
    });
    expect(result.impacts.map(({ direction }) => direction)).toEqual(['request']);
    expect(result.unreachable).toEqual([{ changedType: 'acme.v1.Orphan', fieldNumber: 2 }]);
  });

  it('does not cross package names and treats a partial graph as incomplete', () => {
    const complete = traceProtobufFieldTypeReachability({
      diagnostics: [change('beta.v1.Item', 1)],
      graph: graph([]),
      services: services([method('Get', 'acme.v1.Item', 'acme.v1.Empty')]),
    });
    expect(complete.unreachable).toEqual([{ changedType: 'beta.v1.Item', fieldNumber: 1 }]);

    const partial = traceProtobufFieldTypeReachability({
      diagnostics: [change('acme.v1.Missing', 2)],
      graph: graph(
        [
          {
            fromType: 'acme.v1.Root',
            fieldNumber: 1,
            fieldName: 'missing',
            toType: 'acme.v1.Missing',
          },
        ],
        'incomplete',
      ),
      services: services([method('Get', 'acme.v1.Root', 'acme.v1.Empty')]),
    });
    expect(partial.status).toBe('incomplete');
    expect(partial.impacts).toHaveLength(1);
    expect(partial.unreachable).toEqual([]);
    expect(partial.unresolvedReferences).toEqual([]);
  });

  it('reports unknown reference targets and validates bounded normalized inputs', () => {
    const result = traceProtobufFieldTypeReachability({
      diagnostics: [change('acme.v1.Other', 1)],
      graph: graph(
        [
          {
            fromType: 'acme.v1.Root',
            fieldNumber: 1,
            fieldName: 'unknown',
            toType: 'acme.v1.Absent',
          },
        ],
        'complete',
        ['acme.v1.Root'],
      ),
      services: services([method('Get', 'acme.v1.Root', 'acme.v1.Empty')]),
    });
    expect(result.unresolvedReferences).toEqual([
      { fromType: 'acme.v1.Root', fieldNumber: 1, toType: 'acme.v1.Absent' },
    ]);
    expect(() =>
      traceProtobufFieldTypeReachability({
        diagnostics: [],
        graph: graph(
          Array.from({ length: 10001 }, (_, i) => ({
            fromType: 'acme.v1.Root',
            fieldNumber: i + 1,
            fieldName: 'f',
            toType: 'acme.v1.Target',
          })),
        ),
        services: services([]),
      }),
    ).toThrow('invalid normalized input');
  });
});
