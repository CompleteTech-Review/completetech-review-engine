import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_PACKAGE_MOVES_VERSION,
  diffProtobufPackageMoves,
  type ProtobufMessageAssociation,
  type ProtobufMessagePackage,
} from '../src/protobuf-package-moves.js';
import type { ProtobufInventory, ProtobufMessage } from '../src/protobuf-field-delta.js';

const message = (
  fullName: string,
  fields: ProtobufMessage['fields'] = [],
  options: { incomplete?: boolean; source?: ProtobufMessage['source'] } = {},
): ProtobufMessage => ({
  fullName,
  fields,
  ...(options.incomplete !== undefined ? { incomplete: options.incomplete } : {}),
  ...(options.source ? { source: options.source } : {}),
});

const inventory = (
  messages: ProtobufMessage[],
  status: ProtobufInventory['status'] = 'complete',
): ProtobufInventory => ({ status, messages });

const pkg = (fullName: string, packageName: string): ProtobufMessagePackage => ({
  fullName,
  packageName,
});

const assoc = (beforeFullName: string, afterFullName: string): ProtobufMessageAssociation => ({
  beforeFullName,
  afterFullName,
});

const compare = (input: {
  before: unknown;
  after: unknown;
  beforePackages: unknown;
  afterPackages: unknown;
  associations: unknown;
}) => diffProtobufPackageMoves(input as never);

describe('protobuf package moves', () => {
  it('reports an explicitly associated package move with identical fields and source locations', () => {
    const fields: ProtobufMessage['fields'] = [
      { number: 1, name: 'id', type: 'string' },
      { number: 2, name: 'amount', type: 'int64' },
    ];
    const result = compare({
      before: inventory([
        message('acme.v1.Order', fields, { source: { file: 'proto/v1/order.proto', line: 10 } }),
      ]),
      after: inventory([
        message('acme.v2.Order', fields, { source: { file: 'proto/v2/order.proto', line: 14 } }),
      ]),
      beforePackages: [pkg('acme.v1.Order', 'acme.v1')],
      afterPackages: [pkg('acme.v2.Order', 'acme.v2')],
      associations: [assoc('acme.v1.Order', 'acme.v2.Order')],
    });

    expect(result).toEqual({
      validatorVersion: PROTOBUF_PACKAGE_MOVES_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'package-moved',
          beforeFullName: 'acme.v1.Order',
          afterFullName: 'acme.v2.Order',
          beforePackage: 'acme.v1',
          afterPackage: 'acme.v2',
          beforeLocalName: 'Order',
          afterLocalName: 'Order',
          beforeSource: { file: 'proto/v1/order.proto', line: 10 },
          afterSource: { file: 'proto/v2/order.proto', line: 14 },
          uncertain: false,
          wireCompatibilityClaim: 'none',
          evidenceLevel: 'static_tool',
        },
      ],
      unchanged: [],
      samePackageRenames: [],
    });
  });

  it('uses supplied package info so nested message names are never mistaken for package segments', () => {
    const result = compare({
      before: inventory([
        message('acme.v1.Order.LineItem', [], {
          source: { file: 'proto/v1/order.proto', line: 22 },
        }),
      ]),
      after: inventory([
        message('acme.v2.Order.LineItem', [], {
          source: { file: 'proto/v2/order.proto', line: 28 },
        }),
      ]),
      beforePackages: [pkg('acme.v1.Order.LineItem', 'acme.v1')],
      afterPackages: [pkg('acme.v2.Order.LineItem', 'acme.v2')],
      associations: [assoc('acme.v1.Order.LineItem', 'acme.v2.Order.LineItem')],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'package-moved',
        beforeFullName: 'acme.v1.Order.LineItem',
        afterFullName: 'acme.v2.Order.LineItem',
        beforePackage: 'acme.v1',
        afterPackage: 'acme.v2',
        beforeLocalName: 'Order.LineItem',
        afterLocalName: 'Order.LineItem',
        beforeSource: { file: 'proto/v1/order.proto', line: 22 },
        afterSource: { file: 'proto/v2/order.proto', line: 28 },
        uncertain: false,
        wireCompatibilityClaim: 'none',
        evidenceLevel: 'static_tool',
      },
    ]);

    const reparented = compare({
      before: inventory([message('acme.v1.Order.LineItem')]),
      after: inventory([message('acme.v1.Invoice.LineItem')]),
      beforePackages: [pkg('acme.v1.Order.LineItem', 'acme.v1')],
      afterPackages: [pkg('acme.v1.Invoice.LineItem', 'acme.v1')],
      associations: [assoc('acme.v1.Order.LineItem', 'acme.v1.Invoice.LineItem')],
    });

    expect(reparented.diagnostics).toEqual([]);
    expect(reparented.samePackageRenames).toEqual([
      {
        beforeFullName: 'acme.v1.Order.LineItem',
        afterFullName: 'acme.v1.Invoice.LineItem',
        packageName: 'acme.v1',
        beforeLocalName: 'Order.LineItem',
        afterLocalName: 'Invoice.LineItem',
        uncertain: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps duplicate short names distinct and ignores unrelated new messages', () => {
    const fields: ProtobufMessage['fields'] = [{ number: 1, name: 'id', type: 'string' }];
    const result = compare({
      before: inventory([
        message('acme.v1.Record', fields, { source: { file: 'proto/acme.proto', line: 4 } }),
        message('beta.v1.Record', fields, { source: { file: 'proto/beta.proto', line: 5 } }),
        message('gamma.v1.Removed', fields, { source: { file: 'proto/gamma.proto', line: 6 } }),
      ]),
      after: inventory([
        message('acme.v2.Record', fields, { source: { file: 'proto/acme_v2.proto', line: 9 } }),
        message('beta.v1.Record', fields, { source: { file: 'proto/beta.proto', line: 5 } }),
        message('delta.v1.Record', fields, { source: { file: 'proto/delta.proto', line: 7 } }),
      ]),
      beforePackages: [
        pkg('acme.v1.Record', 'acme.v1'),
        pkg('beta.v1.Record', 'beta.v1'),
        pkg('gamma.v1.Removed', 'gamma.v1'),
      ],
      afterPackages: [
        pkg('acme.v2.Record', 'acme.v2'),
        pkg('beta.v1.Record', 'beta.v1'),
        pkg('delta.v1.Record', 'delta.v1'),
      ],
      associations: [
        assoc('acme.v1.Record', 'acme.v2.Record'),
        assoc('beta.v1.Record', 'beta.v1.Record'),
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'package-moved',
        beforeFullName: 'acme.v1.Record',
        afterFullName: 'acme.v2.Record',
        beforePackage: 'acme.v1',
        afterPackage: 'acme.v2',
        beforeLocalName: 'Record',
        afterLocalName: 'Record',
        beforeSource: { file: 'proto/acme.proto', line: 4 },
        afterSource: { file: 'proto/acme_v2.proto', line: 9 },
        uncertain: false,
        wireCompatibilityClaim: 'none',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-message',
        fullName: 'gamma.v1.Removed',
        packageName: 'gamma.v1',
        localName: 'Removed',
        beforeSource: { file: 'proto/gamma.proto', line: 6 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unchanged).toEqual([
      {
        beforeFullName: 'beta.v1.Record',
        afterFullName: 'beta.v1.Record',
        packageName: 'beta.v1',
        localName: 'Record',
        beforeSource: { file: 'proto/beta.proto', line: 5 },
        afterSource: { file: 'proto/beta.proto', line: 5 },
        uncertain: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not infer a package move without an explicit caller association', () => {
    const fields: ProtobufMessage['fields'] = [{ number: 1, name: 'id', type: 'string' }];
    const result = compare({
      before: inventory([message('acme.v1.Order', fields)]),
      after: inventory([message('acme.v2.Order', fields)]),
      beforePackages: [pkg('acme.v1.Order', 'acme.v1')],
      afterPackages: [pkg('acme.v2.Order', 'acme.v2')],
      associations: [],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-message',
        fullName: 'acme.v1.Order',
        packageName: 'acme.v1',
        localName: 'Order',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects contradictory non-one-to-one mappings and missing or invalid package info', () => {
    const before = inventory([message('acme.v1.A'), message('acme.v1.B')]);
    const after = inventory([message('acme.v2.A'), message('acme.v2.B')]);
    const beforePackages = [pkg('acme.v1.A', 'acme.v1'), pkg('acme.v1.B', 'acme.v1')];
    const afterPackages = [pkg('acme.v2.A', 'acme.v2'), pkg('acme.v2.B', 'acme.v2')];

    // One-to-many (same beforeFullName mapped twice)
    expect(() =>
      compare({
        before,
        after,
        beforePackages,
        afterPackages,
        associations: [assoc('acme.v1.A', 'acme.v2.A'), assoc('acme.v1.A', 'acme.v2.B')],
      }),
    ).toThrow('invalid normalized input');

    // Many-to-one (same afterFullName mapped twice)
    expect(() =>
      compare({
        before,
        after,
        beforePackages,
        afterPackages,
        associations: [assoc('acme.v1.A', 'acme.v2.A'), assoc('acme.v1.B', 'acme.v2.A')],
      }),
    ).toThrow('invalid normalized input');

    // Duplicate exact mapping
    expect(() =>
      compare({
        before,
        after,
        beforePackages,
        afterPackages,
        associations: [assoc('acme.v1.A', 'acme.v2.A'), assoc('acme.v1.A', 'acme.v2.A')],
      }),
    ).toThrow('invalid normalized input');

    // Missing package info for a declared message
    expect(() =>
      compare({
        before,
        after,
        beforePackages: [pkg('acme.v1.A', 'acme.v1')],
        afterPackages,
        associations: [],
      }),
    ).toThrow('invalid normalized input');

    // Package name that is not a prefix of fullName
    expect(() =>
      compare({
        before: inventory([message('acme.v1.A')]),
        after: inventory([]),
        beforePackages: [pkg('acme.v1.A', 'other.v1')],
        afterPackages: [],
        associations: [],
      }),
    ).toThrow('invalid normalized input');

    // Root package is accepted explicitly with empty string
    const rootResult = compare({
      before: inventory([message('RootMsg')]),
      after: inventory([message('acme.v1.RootMsg')]),
      beforePackages: [pkg('RootMsg', '')],
      afterPackages: [pkg('acme.v1.RootMsg', 'acme.v1')],
      associations: [assoc('RootMsg', 'acme.v1.RootMsg')],
    });
    expect(rootResult.diagnostics).toEqual([
      {
        code: 'package-moved',
        beforeFullName: 'RootMsg',
        afterFullName: 'acme.v1.RootMsg',
        beforePackage: '',
        afterPackage: 'acme.v1',
        beforeLocalName: 'RootMsg',
        afterLocalName: 'RootMsg',
        uncertain: false,
        wireCompatibilityClaim: 'none',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces deterministic output regardless of input ordering', () => {
    const beforeA = message('zeta.v1.Item');
    const beforeB = message('alpha.v1.Item');
    const beforeC = message('middle.v1.Removed');
    const afterA = message('zeta.v2.Item');
    const afterB = message('alpha.v2.Item');

    const forward = compare({
      before: inventory([beforeA, beforeB, beforeC]),
      after: inventory([afterA, afterB]),
      beforePackages: [
        pkg('zeta.v1.Item', 'zeta.v1'),
        pkg('alpha.v1.Item', 'alpha.v1'),
        pkg('middle.v1.Removed', 'middle.v1'),
      ],
      afterPackages: [pkg('zeta.v2.Item', 'zeta.v2'), pkg('alpha.v2.Item', 'alpha.v2')],
      associations: [
        assoc('zeta.v1.Item', 'zeta.v2.Item'),
        assoc('alpha.v1.Item', 'alpha.v2.Item'),
      ],
    });

    const reversed = compare({
      before: inventory([beforeC, beforeB, beforeA]),
      after: inventory([afterB, afterA]),
      beforePackages: [
        pkg('middle.v1.Removed', 'middle.v1'),
        pkg('alpha.v1.Item', 'alpha.v1'),
        pkg('zeta.v1.Item', 'zeta.v1'),
      ],
      afterPackages: [pkg('alpha.v2.Item', 'alpha.v2'), pkg('zeta.v2.Item', 'zeta.v2')],
      associations: [
        assoc('alpha.v1.Item', 'alpha.v2.Item'),
        assoc('zeta.v1.Item', 'zeta.v2.Item'),
      ],
    });

    expect(forward).toEqual(reversed);
    expect(forward.diagnostics.map((d) => d.code)).toEqual([
      'package-moved',
      'package-moved',
      'removed-message',
    ]);
    expect(
      forward.diagnostics.filter((d) => d.code === 'package-moved').map((d) => d.beforeFullName),
    ).toEqual(['alpha.v1.Item', 'zeta.v1.Item']);
  });

  it('flags unresolved associations, incomplete declarations, and incomplete inventories as uncertain', () => {
    const unresolved = compare({
      before: inventory([message('acme.v1.Order')]),
      after: inventory([]),
      beforePackages: [pkg('acme.v1.Order', 'acme.v1')],
      afterPackages: [],
      associations: [
        assoc('acme.v1.Order', 'acme.v2.Missing'),
        assoc('acme.v1.Ghost', 'acme.v2.Ghost'),
      ],
    });

    expect(unresolved.status).toBe('inconclusive');
    expect(unresolved.diagnostics).toEqual([
      {
        code: 'unresolved-association',
        beforeFullName: 'acme.v1.Ghost',
        afterFullName: 'acme.v2.Ghost',
        missingSide: 'both',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unresolved-association',
        beforeFullName: 'acme.v1.Order',
        afterFullName: 'acme.v2.Missing',
        missingSide: 'after',
        evidenceLevel: 'static_tool',
      },
    ]);

    const incompleteMsg = compare({
      before: inventory([
        message('acme.v1.Order', [], {
          incomplete: true,
          source: { file: 'proto/v1/order.proto', line: 3 },
        }),
      ]),
      after: inventory([message('acme.v2.Order')]),
      beforePackages: [pkg('acme.v1.Order', 'acme.v1')],
      afterPackages: [pkg('acme.v2.Order', 'acme.v2')],
      associations: [assoc('acme.v1.Order', 'acme.v2.Order')],
    });

    expect(incompleteMsg.status).toBe('inconclusive');
    expect(incompleteMsg.diagnostics).toEqual([
      {
        code: 'incomplete-message',
        fullName: 'acme.v1.Order',
        side: 'before',
        source: { file: 'proto/v1/order.proto', line: 3 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'package-moved',
        beforeFullName: 'acme.v1.Order',
        afterFullName: 'acme.v2.Order',
        beforePackage: 'acme.v1',
        afterPackage: 'acme.v2',
        beforeLocalName: 'Order',
        afterLocalName: 'Order',
        beforeSource: { file: 'proto/v1/order.proto', line: 3 },
        uncertain: true,
        wireCompatibilityClaim: 'none',
        evidenceLevel: 'static_tool',
      },
    ]);

    const incompleteInventory = compare({
      before: inventory([message('acme.v1.Order'), message('acme.v1.Gone')]),
      after: inventory([message('acme.v2.Order')], 'incomplete'),
      beforePackages: [pkg('acme.v1.Order', 'acme.v1'), pkg('acme.v1.Gone', 'acme.v1')],
      afterPackages: [pkg('acme.v2.Order', 'acme.v2')],
      associations: [assoc('acme.v1.Order', 'acme.v2.Order')],
    });

    expect(incompleteInventory.status).toBe('inconclusive');
    expect(incompleteInventory.diagnostics.map((d) => d.code)).toEqual([
      'inventory-incomplete',
      'package-moved',
    ]);
    const moved = incompleteInventory.diagnostics.find((d) => d.code === 'package-moved');
    expect(moved?.uncertain).toBe(true);
  });
});
