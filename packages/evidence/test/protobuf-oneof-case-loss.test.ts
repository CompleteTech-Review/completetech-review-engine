import { describe, expect, it } from 'vitest';
import { diffProtobufOneofCaseLoss } from '../src/protobuf-oneof-case-loss.js';
import type {
  ProtobufOneofField,
  ProtobufOneofInventory,
  ProtobufOneofMessage,
} from '../src/protobuf-oneof-membership.js';
import type { ProtobufRpcMethod, ProtobufServiceInventory } from '../src/protobuf-rpc-delta.js';

const source = (line: number) => ({ file: 'api.proto', line });
const field = (number: number, oneof?: string): ProtobufOneofField => ({
  number,
  name: `case_${number}`,
  type: 'string',
  ...(oneof ? { oneof } : {}),
});
const request = (fields: ProtobufOneofField[], fullName = 'a.Request'): ProtobufOneofMessage => ({
  fullName,
  fields,
});
const messages = (...messages: ProtobufOneofMessage[]): ProtobufOneofInventory => ({
  status: 'complete',
  messages,
});
const method = (
  name: string,
  requestType = 'a.Request',
  responseType = 'a.Reply',
): ProtobufRpcMethod => ({ name, requestType, responseType });
const rpcs = (...methods: ProtobufRpcMethod[]): ProtobufServiceInventory => ({
  status: 'complete',
  services: [{ fullName: 'a.Service', methods }],
});
const single = rpcs(method('Call'));
const deletion = {
  beforeRpcs: single,
  afterRpcs: single,
  beforeMessages: messages(request([field(1, 'choice')])),
  afterMessages: messages(request([])),
};
const diff = (changes: Partial<typeof deletion> = {}) =>
  diffProtobufOneofCaseLoss({ ...deletion, ...changes });

describe('protobuf request oneof case loss', () => {
  it('groups complete and partial losses per shared request RPC with its own definition locations', () => {
    const services = (line: number): ProtobufServiceInventory => ({
      status: 'complete',
      services: [
        {
          fullName: 'a.Service',
          source: source(line),
          methods: [
            { ...method('Write'), source: source(line + 2) },
            { ...method('Read'), source: source(line + 1) },
          ],
        },
      ],
    });
    const sibling = field(9, 'untouched');
    const kept = field(5, 'address');
    const input = {
      beforeRpcs: services(1),
      afterRpcs: services(11),
      beforeMessages: messages({
        ...request([
          field(10, 'user'),
          sibling,
          kept,
          field(1, 'address'),
          { ...field(2, 'user'), source: source(6) },
        ]),
        source: source(4),
      }),
      afterMessages: messages({ ...request([kept, sibling]), source: source(14) }),
    };
    const result = diff(input);
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [],
      observations: ['Read', 'Write'].map((methodName, index) => ({
        code: 'oneof-case-loss',
        fullName: 'a.Service',
        methodName,
        requestType: 'a.Request',
        beforeServiceSource: source(1),
        afterServiceSource: source(11),
        beforeMethodSource: source(2 + index),
        afterMethodSource: source(12 + index),
        beforeMessageSource: source(4),
        afterMessageSource: source(14),
        groups: [
          {
            oneof: 'address',
            loss: 'partial',
            lostCases: [{ fieldNumber: 1, fieldName: 'case_1' }],
          },
          {
            oneof: 'user',
            loss: 'complete',
            lostCases: [
              { fieldNumber: 2, fieldName: 'case_2', beforeSource: source(6) },
              { fieldNumber: 10, fieldName: 'case_10' },
            ],
          },
        ],
        evidenceLevel: 'static_tool',
      })),
    });
    expect(result.observations[0]?.beforeMethodSource).not.toBe(
      input.beforeRpcs.services[0]?.methods[1]?.source,
    );
  });

  it('keeps identical service, method and message names in separate packages and orders shuffled inputs', () => {
    function compare(packages: string[], reverse: boolean) {
      const order = <T>(items: T[]) => (reverse ? items.reverse() : items);
      const inventory = {
        status: 'complete' as const,
        services: packages.map((pkg) => ({
          fullName: pkg + '.Service',
          methods: order(['Write', 'Read']).map((name) => method(name, pkg + '.Request')),
        })),
      };
      return diff({
        beforeRpcs: inventory,
        afterRpcs: inventory,
        beforeMessages: messages(
          ...packages.map((pkg) =>
            request(order([field(2, pkg), field(1, pkg)]), pkg + '.Request'),
          ),
        ),
        afterMessages: messages(
          ...packages.map((pkg) => request(pkg === 'a' ? [field(1, pkg)] : [], pkg + '.Request')),
        ),
      });
    }
    const result = compare(['b', 'a'], false);
    expect(result).toEqual(compare(['a', 'b'], true));
    expect(
      result.observations.map((item) => [
        item.fullName,
        item.methodName,
        item.requestType,
        item.groups[0]?.oneof,
        item.groups[0]?.loss,
      ]),
    ).toEqual([
      ['a.Service', 'Read', 'a.Request', 'a', 'partial'],
      ['a.Service', 'Write', 'a.Request', 'a', 'partial'],
      ['b.Service', 'Read', 'b.Request', 'b', 'complete'],
      ['b.Service', 'Write', 'b.Request', 'b', 'complete'],
    ]);
  });

  it('excludes response-only uses, nested messages, removed methods and changed request types', () => {
    const wrapper = request([{ ...field(1), type: 'a.Request' }], 'a.Wrapper');
    const read = method('Read', 'a.Wrapper', 'a.Request');
    const result = diff({
      beforeRpcs: rpcs(read, method('Gone'), method('Changed')),
      afterRpcs: rpcs(read, method('Changed', 'a.Wrapper'), method('Added')),
      beforeMessages: messages(wrapper, ...deletion.beforeMessages.messages),
      afterMessages: messages(wrapper, ...deletion.afterMessages.messages),
    });
    expect(result).toMatchObject({ status: 'compared', observations: [], diagnostics: [] });
  });

  it('ignores ordinary fields, synthetic wrappers and retained numbers even after moves, renames or type changes', () => {
    const result = diff({
      beforeMessages: messages(
        request([
          field(1),
          { ...field(2, '_optional'), syntheticOptionalOneof: true },
          field(3, 'choice'),
          field(4, 'choice'),
          field(5, 'choice'),
          field(6, 'choice'),
        ]),
      ),
      afterMessages: messages(
        request([
          field(3, 'other'),
          field(4),
          { ...field(5, 'choice'), name: 'renamed' },
          { ...field(6, 'choice'), type: 'bool' },
        ]),
      ),
    });
    expect(result).toMatchObject({ status: 'compared', observations: [], diagnostics: [] });
  });

  it('ignores a pure case rename and a pure group rename', () => {
    const result = diff({
      beforeMessages: messages(request([field(1, 'first'), field(2, 'second')])),
      afterMessages: messages(
        request([{ ...field(1, 'first'), name: 'renamed' }, field(2, 'renamed_group')]),
      ),
    });
    expect(result).toMatchObject({ status: 'compared', observations: [], diagnostics: [] });
  });

  it('does not interpret a missing after descriptor as deletion of every case', () => {
    expect(diff({ afterMessages: messages() })).toMatchObject({
      status: 'inconclusive',
      observations: [],
      diagnostics: [{ code: 'message-missing', messageType: 'a.Request', side: 'after' }],
    });
  });

  it('counts only deleted numbers when a surviving case moves and the response changes', () => {
    const result = diff({
      afterRpcs: rpcs(method('Call', 'a.Request', 'b.Reply')),
      beforeMessages: messages(request([field(1, 'choice'), field(2, 'choice')])),
      afterMessages: messages(request([field(2, 'other')])),
    });
    expect(result.observations).toMatchObject([
      {
        groups: [
          {
            oneof: 'choice',
            loss: 'partial',
            lostCases: [{ fieldNumber: 1 }],
          },
        ],
      },
    ]);
  });

  it('reports missing direct request references by side and retains independent evidence', () => {
    const services = rpcs(method('Unknown', 'b.Request'), method('Call'));
    const result = diff({ beforeRpcs: services, afterRpcs: services });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual(
      ['before', 'after'].map((side) => ({
        code: 'message-missing',
        side,
        fullName: 'a.Service',
        methodName: 'Unknown',
        direction: 'request',
        messageType: 'b.Request',
        evidenceLevel: 'static_tool',
      })),
    );
    expect(result.observations).toMatchObject([
      { methodName: 'Call', groups: [{ loss: 'complete' }] },
    ]);
  });

  it.each(['before', 'after'] as const)(
    'suppresses uncertain %s inventories and descriptors',
    (side) => {
      const uncertain = {
        ...request(side === 'before' ? [field(1, 'choice')] : []),
        incomplete: true,
        source: source(5),
      };
      const inputs = [
        [{ [`${side}Messages`]: messages(uncertain) }, 'incomplete-message'],
        [
          {
            [`${side}Messages`]: messages(
              request([{ ...field(2, 'choice'), unresolved: true }, ...uncertain.fields]),
            ),
          },
          'unresolved-membership',
        ],
        [
          { [`${side}Messages`]: { ...deletion[`${side}Messages`], status: 'unknown' } },
          'inventory-unknown',
        ],
        [{ [`${side}Rpcs`]: { ...single, status: 'incomplete' } }, 'inventory-incomplete'],
        [
          {
            [`${side}Rpcs`]: {
              ...single,
              services: [{ ...single.services[0]!, incomplete: true }],
            },
          },
          'incomplete-service',
        ],
      ] as const;
      for (const [changes, code] of inputs) {
        expect(diff(changes)).toMatchObject({
          status: 'inconclusive',
          observations: [],
          diagnostics: [{ code, side, evidenceLevel: 'static_tool' }],
        });
      }
    },
  );

  it('rejects malformed normalized data on either side without echoing values', () => {
    for (const changes of [
      { beforeRpcs: rpcs(method('Twice'), method('Twice')) },
      { afterRpcs: rpcs(method('Call', 'a.Request', 'bad response')) },
      { beforeMessages: messages(request([field(1, 'group'), field(1, 'other')])) },
      { afterMessages: messages(request([field(1, 'bad group')])) },
      { beforeMessages: messages(request([{ ...field(1, 'group'), source: source(0) }])) },
      { afterMessages: messages(request([{ ...field(1), syntheticOptionalOneof: true }])) },
      { beforeMessages: messages(request(new Array<ProtobufOneofField>(1))) },
      { afterMessages: messages(request(Array.from({ length: 10001 }, (_, i) => field(i + 1)))) },
    ]) {
      expect(() => diff(changes)).toThrow(/^invalid normalized input$/);
    }
  });

  it('applies the field impact bound before grouping shared request deletions', () => {
    // The same messages in the response direction must not consume this budget.
    const services = rpcs(
      method('Call', 'a.Request', 'a.Request'),
      method('Other', 'a.Request', 'a.Request'),
    );
    const run = (count: number) =>
      diff({
        beforeRpcs: services,
        afterRpcs: services,
        beforeMessages: messages(
          request(Array.from({ length: count }, (_, i) => field(i + 1, 'choice'))),
        ),
      });
    expect(run(5000).observations[1]?.groups[0]?.lostCases).toHaveLength(5000);
    expect(() => run(5001)).toThrow('protobuf RPC field impact limit exceeded');
  });
});
