import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_FIELD_MASK_IDENTITY_DRIFT_VERSION,
  diffProtobufFieldMaskIdentityDrift,
  type ProtobufFieldMaskIdentityField,
  type ProtobufFieldMaskIdentityInventory,
  type ProtobufFieldMaskIdentityMessage,
  type ProtobufFieldMaskIdentityPathEntry,
} from '../src/protobuf-field-mask-identity-drift.js';

const scalar = (
  name: string,
  number?: number,
  extra: Partial<ProtobufFieldMaskIdentityField> = {},
): ProtobufFieldMaskIdentityField => ({
  name,
  kind: 'scalar',
  repeated: false,
  ...(number !== undefined ? { number } : {}),
  ...extra,
});

const msgField = (
  name: string,
  messageType: string,
  number?: number,
  extra: Partial<ProtobufFieldMaskIdentityField> = {},
): ProtobufFieldMaskIdentityField => ({
  name,
  kind: 'message',
  repeated: false,
  messageType,
  ...(number !== undefined ? { number } : {}),
  ...extra,
});

const message = (
  fullName: string,
  fields: ProtobufFieldMaskIdentityField[],
  extra: Partial<ProtobufFieldMaskIdentityMessage> = {},
): ProtobufFieldMaskIdentityMessage => ({ fullName, fields, ...extra });

const inventory = (
  messages: ProtobufFieldMaskIdentityMessage[],
  status: ProtobufFieldMaskIdentityInventory['status'] = 'complete',
): ProtobufFieldMaskIdentityInventory => ({ status, messages });

const pathEntry = (
  rootMessage: string,
  path: string,
  extra: Partial<ProtobufFieldMaskIdentityPathEntry> = {},
): ProtobufFieldMaskIdentityPathEntry => ({ rootMessage, path, ...extra });

describe('protobuf FieldMask identity drift assessment', () => {
  it('detects a rename exchange that preserves path spelling as leaf renumbering', () => {
    const before = inventory([
      message('acme.v1.UpdateUser', [msgField('profile', 'acme.v1.Profile', 1)]),
      message('acme.v1.Profile', [
        scalar('display_name', 1, { source: { file: 'profile.proto', line: 5 } }),
        scalar('full_name', 2, { source: { file: 'profile.proto', line: 6 } }),
      ]),
    ]);
    const after = inventory([
      message('acme.v1.UpdateUser', [msgField('profile', 'acme.v1.Profile', 1)]),
      message('acme.v1.Profile', [
        scalar('full_name', 1, { source: { file: 'profile.proto', line: 5 } }),
        scalar('display_name', 2, { source: { file: 'profile.proto', line: 6 } }),
      ]),
    ]);

    const result = diffProtobufFieldMaskIdentityDrift({
      before,
      after,
      paths: [
        pathEntry('acme.v1.UpdateUser', 'profile.display_name', {
          source: { file: 'masks.txt', line: 2 },
        }),
        pathEntry('acme.v1.UpdateUser', 'profile.full_name', {
          source: { file: 'masks.txt', line: 3 },
        }),
      ],
    });

    expect(result).toEqual({
      validatorVersion: PROTOBUF_FIELD_MASK_IDENTITY_DRIFT_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'field-mask-identity-drift',
          driftKind: 'leaf-renumbering',
          rootMessage: 'acme.v1.UpdateUser',
          path: 'profile.display_name',
          segment: 'display_name',
          segmentIndex: 1,
          beforeMessage: 'acme.v1.Profile',
          afterMessage: 'acme.v1.Profile',
          beforeFieldNumber: 1,
          afterFieldNumber: 2,
          pathSource: { file: 'masks.txt', line: 2 },
          beforeSource: { file: 'profile.proto', line: 5 },
          afterSource: { file: 'profile.proto', line: 6 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'field-mask-identity-drift',
          driftKind: 'leaf-renumbering',
          rootMessage: 'acme.v1.UpdateUser',
          path: 'profile.full_name',
          segment: 'full_name',
          segmentIndex: 1,
          beforeMessage: 'acme.v1.Profile',
          afterMessage: 'acme.v1.Profile',
          beforeFieldNumber: 2,
          afterFieldNumber: 1,
          pathSource: { file: 'masks.txt', line: 3 },
          beforeSource: { file: 'profile.proto', line: 6 },
          afterSource: { file: 'profile.proto', line: 5 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes identical field numbers in different containing messages as intermediate retarget', () => {
    const before = inventory([
      message('acme.v1.Order', [
        msgField('shipping', 'acme.v1.AddressV1', 1, {
          source: { file: 'order.proto', line: 10 },
        }),
      ]),
      message('acme.v1.AddressV1', [scalar('city', 1)]),
      message('acme.v1.AddressV2', [scalar('city', 1)]),
    ]);
    const after = inventory([
      message('acme.v1.Order', [
        msgField('shipping', 'acme.v1.AddressV2', 1, {
          source: { file: 'order.proto', line: 10 },
        }),
      ]),
      message('acme.v1.AddressV1', [scalar('city', 1)]),
      message('acme.v1.AddressV2', [scalar('city', 1)]),
    ]);

    const result = diffProtobufFieldMaskIdentityDrift({
      before,
      after,
      paths: [pathEntry('acme.v1.Order', 'shipping.city')],
    });

    expect(result).toEqual({
      validatorVersion: PROTOBUF_FIELD_MASK_IDENTITY_DRIFT_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'field-mask-identity-drift',
          driftKind: 'intermediate-retarget',
          rootMessage: 'acme.v1.Order',
          path: 'shipping.city',
          segment: 'shipping',
          segmentIndex: 0,
          beforeMessage: 'acme.v1.Order',
          afterMessage: 'acme.v1.Order',
          beforeFieldNumber: 1,
          afterFieldNumber: 1,
          beforeTargetMessage: 'acme.v1.AddressV1',
          afterTargetMessage: 'acme.v1.AddressV2',
          beforeSource: { file: 'order.proto', line: 10 },
          afterSource: { file: 'order.proto', line: 10 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports the first divergent component when both intermediate and leaf drift', () => {
    const before = inventory([
      message('acme.v1.Order', [msgField('shipping', 'acme.v1.Address', 1)]),
      message('acme.v1.Address', [scalar('city', 2)]),
    ]);
    const after = inventory([
      message('acme.v1.Order', [msgField('shipping', 'acme.v1.Address', 3)]),
      message('acme.v1.Address', [scalar('city', 4)]),
    ]);

    const result = diffProtobufFieldMaskIdentityDrift({
      before,
      after,
      paths: [pathEntry('acme.v1.Order', 'shipping.city')],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'field-mask-identity-drift',
        driftKind: 'intermediate-retarget',
        rootMessage: 'acme.v1.Order',
        path: 'shipping.city',
        segment: 'shipping',
        segmentIndex: 0,
        beforeMessage: 'acme.v1.Order',
        afterMessage: 'acme.v1.Order',
        beforeFieldNumber: 1,
        afterFieldNumber: 3,
        beforeTargetMessage: 'acme.v1.Address',
        afterTargetMessage: 'acme.v1.Address',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('emits no diagnostics for unchanged numbered paths', () => {
    const schema = inventory([
      message('acme.v1.Order', [
        msgField('shipping', 'acme.v1.Address', 1),
        scalar('tags', 2, { repeated: true }),
      ]),
      message('acme.v1.Address', [scalar('city', 1), scalar('zip', 2)]),
    ]);

    const result = diffProtobufFieldMaskIdentityDrift({
      before: schema,
      after: schema,
      paths: [pathEntry('acme.v1.Order', 'shipping.city'), pathEntry('acme.v1.Order', 'tags')],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps unresolved paths and invalid repeated intermediates out of drift and missing-path diagnostics', () => {
    const before = inventory([
      message('acme.v1.Order', [
        msgField('lines', 'acme.v1.Line', 1),
        scalar('summary', 2),
        scalar('removed_leaf', 3),
      ]),
      message('acme.v1.Line', [scalar('sku', 1)]),
    ]);
    const after = inventory([
      message('acme.v1.Order', [
        msgField('lines', 'acme.v1.Line', 9, { repeated: true }),
        scalar('summary', 20),
      ]),
      message('acme.v1.Line', [scalar('sku', 99)]),
    ]);

    const result = diffProtobufFieldMaskIdentityDrift({
      before,
      after,
      paths: [
        pathEntry('acme.v1.Order', 'lines.sku'),
        pathEntry('acme.v1.Order', 'summary.nested'),
        pathEntry('acme.v1.Order', 'removed_leaf'),
        pathEntry('acme.v1.Order', 'never_existed'),
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles recursive message types traversed by finite paths', () => {
    const before = inventory([
      message('acme.v1.Node', [msgField('child', 'acme.v1.Node', 1), scalar('value', 2)]),
    ]);
    const afterSame = inventory([
      message('acme.v1.Node', [msgField('child', 'acme.v1.Node', 1), scalar('value', 2)]),
    ]);
    const afterRenumberedLeaf = inventory([
      message('acme.v1.Node', [msgField('child', 'acme.v1.Node', 1), scalar('value', 3)]),
    ]);
    const afterRenumberedChild = inventory([
      message('acme.v1.Node', [msgField('child', 'acme.v1.Node', 4), scalar('value', 2)]),
    ]);

    expect(
      diffProtobufFieldMaskIdentityDrift({
        before,
        after: afterSame,
        paths: [pathEntry('acme.v1.Node', 'child.child.child.value')],
      }),
    ).toEqual({
      validatorVersion: PROTOBUF_FIELD_MASK_IDENTITY_DRIFT_VERSION,
      status: 'compared',
      diagnostics: [],
    });

    expect(
      diffProtobufFieldMaskIdentityDrift({
        before,
        after: afterRenumberedLeaf,
        paths: [pathEntry('acme.v1.Node', 'child.child.child.value')],
      }),
    ).toEqual({
      validatorVersion: PROTOBUF_FIELD_MASK_IDENTITY_DRIFT_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'field-mask-identity-drift',
          driftKind: 'leaf-renumbering',
          rootMessage: 'acme.v1.Node',
          path: 'child.child.child.value',
          segment: 'value',
          segmentIndex: 3,
          beforeMessage: 'acme.v1.Node',
          afterMessage: 'acme.v1.Node',
          beforeFieldNumber: 2,
          afterFieldNumber: 3,
          evidenceLevel: 'static_tool',
        },
      ],
    });

    expect(
      diffProtobufFieldMaskIdentityDrift({
        before,
        after: afterRenumberedChild,
        paths: [pathEntry('acme.v1.Node', 'child.child.child.value')],
      }),
    ).toEqual({
      validatorVersion: PROTOBUF_FIELD_MASK_IDENTITY_DRIFT_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'field-mask-identity-drift',
          driftKind: 'intermediate-retarget',
          rootMessage: 'acme.v1.Node',
          path: 'child.child.child.value',
          segment: 'child',
          segmentIndex: 0,
          beforeMessage: 'acme.v1.Node',
          afterMessage: 'acme.v1.Node',
          beforeFieldNumber: 1,
          afterFieldNumber: 4,
          beforeTargetMessage: 'acme.v1.Node',
          afterTargetMessage: 'acme.v1.Node',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps missing descriptors, missing roots, incomplete inventories, and missing field numbers inconclusive', () => {
    const missingNested = inventory([
      message('acme.v1.Root', [msgField('nested', 'acme.v1.Missing', 1)]),
    ]);
    const nestedResult = diffProtobufFieldMaskIdentityDrift({
      before: missingNested,
      after: missingNested,
      paths: [pathEntry('acme.v1.Root', 'nested.leaf')],
    });
    expect(nestedResult.status).toBe('inconclusive');
    expect(nestedResult.diagnostics).toEqual([
      {
        code: 'missing-descriptor',
        side: 'before',
        rootMessage: 'acme.v1.Root',
        path: 'nested.leaf',
        messageFullName: 'acme.v1.Missing',
        segment: 'leaf',
        segmentIndex: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-descriptor',
        side: 'after',
        rootMessage: 'acme.v1.Root',
        path: 'nested.leaf',
        messageFullName: 'acme.v1.Missing',
        segment: 'leaf',
        segmentIndex: 1,
        evidenceLevel: 'static_tool',
      },
    ]);

    const missingRootResult = diffProtobufFieldMaskIdentityDrift({
      before: inventory([message('acme.v1.Root', [scalar('a', 1)])]),
      after: inventory([]),
      paths: [pathEntry('acme.v1.Root', 'a')],
    });
    expect(missingRootResult.status).toBe('inconclusive');
    expect(missingRootResult.diagnostics).toEqual([
      {
        code: 'missing-root-message',
        side: 'after',
        rootMessage: 'acme.v1.Root',
        path: 'a',
        evidenceLevel: 'static_tool',
      },
    ]);

    const incompleteInvResult = diffProtobufFieldMaskIdentityDrift({
      before: inventory([message('acme.v1.Root', [scalar('a', 1)])]),
      after: inventory([message('acme.v1.Root', [])], 'incomplete'),
      paths: [pathEntry('acme.v1.Root', 'a')],
    });
    expect(incompleteInvResult.status).toBe('inconclusive');
    expect(incompleteInvResult.diagnostics.map((d) => d.code)).toEqual([
      'inventory-incomplete',
      'incomplete-message',
    ]);

    const missingNumberResult = diffProtobufFieldMaskIdentityDrift({
      before: inventory([message('acme.v1.Root', [scalar('a')])]),
      after: inventory([message('acme.v1.Root', [scalar('a', 2)])]),
      paths: [pathEntry('acme.v1.Root', 'a')],
    });
    expect(missingNumberResult.status).toBe('inconclusive');
    expect(missingNumberResult.diagnostics).toEqual([
      {
        code: 'missing-field-number',
        side: 'before',
        rootMessage: 'acme.v1.Root',
        path: 'a',
        messageFullName: 'acme.v1.Root',
        segment: 'a',
        segmentIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed, duplicate, sparse, and over-limit inputs', () => {
    const validMsg = message('acme.v1.Root', [scalar('a', 1)]);
    const validInv = inventory([validMsg]);

    expect(() =>
      diffProtobufFieldMaskIdentityDrift({
        before: validInv,
        after: validInv,
        paths: [pathEntry('acme.v1.Root', 'a..b')],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      diffProtobufFieldMaskIdentityDrift({
        before: inventory([message('acme.v1.Root', [scalar('a', 1), scalar('b', 1)])]),
        after: validInv,
        paths: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      diffProtobufFieldMaskIdentityDrift({
        before: validInv,
        after: validInv,
        paths: [pathEntry('acme.v1.Root', 'a'), pathEntry('acme.v1.Root', 'a')],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      diffProtobufFieldMaskIdentityDrift({
        before: inventory([message('acme.v1.Root', [scalar('a', 19000)])]),
        after: validInv,
        paths: [],
      }),
    ).toThrow('invalid normalized input');

    const tooDeep = Array.from({ length: 33 }, (_, i) => `s${i}`).join('.');
    expect(() =>
      diffProtobufFieldMaskIdentityDrift({
        before: validInv,
        after: validInv,
        paths: [pathEntry('acme.v1.Root', tooDeep)],
      }),
    ).toThrow('invalid normalized input');
  });

  it('keeps diagnostic ordering stable under input reordering', () => {
    const before = inventory([message('acme.v1.Root', [scalar('b', 2), scalar('a', 1)])]);
    const after = inventory([message('acme.v1.Root', [scalar('a', 2), scalar('b', 1)])]);

    const first = diffProtobufFieldMaskIdentityDrift({
      before,
      after,
      paths: [pathEntry('acme.v1.Root', 'b'), pathEntry('acme.v1.Root', 'a')],
    });
    const second = diffProtobufFieldMaskIdentityDrift({
      before,
      after,
      paths: [pathEntry('acme.v1.Root', 'a'), pathEntry('acme.v1.Root', 'b')],
    });
    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => ('path' in d ? d.path : ''))).toEqual(['a', 'b']);
  });
});
