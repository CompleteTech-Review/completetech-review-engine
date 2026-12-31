import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_FIELD_MASK_PATHS_VERSION,
  diffProtobufFieldMaskPaths,
  type ProtobufFieldMaskField,
  type ProtobufFieldMaskInventory,
  type ProtobufFieldMaskMessage,
  type ProtobufFieldMaskPathEntry,
} from '../src/protobuf-field-mask-paths.js';

const scalar = (
  name: string,
  extra: Partial<ProtobufFieldMaskField> = {},
): ProtobufFieldMaskField => ({
  name,
  kind: 'scalar',
  repeated: false,
  ...extra,
});

const msgField = (
  name: string,
  messageType: string,
  extra: Partial<ProtobufFieldMaskField> = {},
): ProtobufFieldMaskField => ({
  name,
  kind: 'message',
  repeated: false,
  messageType,
  ...extra,
});

const message = (
  fullName: string,
  fields: ProtobufFieldMaskField[],
  extra: Partial<ProtobufFieldMaskMessage> = {},
): ProtobufFieldMaskMessage => ({ fullName, fields, ...extra });

const inventory = (
  messages: ProtobufFieldMaskMessage[],
  status: ProtobufFieldMaskInventory['status'] = 'complete',
): ProtobufFieldMaskInventory => ({ status, messages });

const pathEntry = (
  rootMessage: string,
  path: string,
  extra: Partial<ProtobufFieldMaskPathEntry> = {},
): ProtobufFieldMaskPathEntry => ({ rootMessage, path, ...extra });

describe('protobuf FieldMask path assessment', () => {
  it('reports nested field renames even when numeric tags are unchanged', () => {
    const before = inventory([
      message('acme.v1.UpdateUser', [msgField('profile', 'acme.v1.Profile', { number: 1 })]),
      message('acme.v1.Profile', [scalar('display_name', { number: 1 })]),
    ]);
    const after = inventory([
      message('acme.v1.UpdateUser', [msgField('profile', 'acme.v1.Profile', { number: 1 })]),
      message('acme.v1.Profile', [
        scalar('full_name', { number: 1, source: { file: 'profile.proto', line: 8 } }),
      ]),
    ]);

    const result = diffProtobufFieldMaskPaths({
      before,
      after,
      paths: [
        pathEntry('acme.v1.UpdateUser', 'profile.display_name', {
          source: { file: 'masks.txt', line: 2 },
        }),
      ],
    });

    expect(result).toEqual({
      validatorVersion: PROTOBUF_FIELD_MASK_PATHS_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'broken-field-mask-path',
          rootMessage: 'acme.v1.UpdateUser',
          path: 'profile.display_name',
          segment: 'display_name',
          segmentIndex: 1,
          parentMessage: 'acme.v1.Profile',
          reason: 'missing-field',
          pathSource: { file: 'masks.txt', line: 2 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports the first newly broken segment when a singular intermediate becomes repeated or scalar', () => {
    const before = inventory([
      message('acme.v1.Order', [
        msgField('shipping', 'acme.v1.Address'),
        msgField('billing', 'acme.v1.Address'),
      ]),
      message('acme.v1.Address', [scalar('city')]),
    ]);
    const after = inventory([
      message('acme.v1.Order', [
        msgField('shipping', 'acme.v1.Address', {
          repeated: true,
          source: { file: 'order.proto', line: 10 },
        }),
        scalar('billing', { source: { file: 'order.proto', line: 11 } }),
      ]),
      message('acme.v1.Address', [scalar('city')]),
    ]);

    const result = diffProtobufFieldMaskPaths({
      before,
      after,
      paths: [
        pathEntry('acme.v1.Order', 'shipping.city'),
        pathEntry('acme.v1.Order', 'billing.city'),
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'broken-field-mask-path',
        rootMessage: 'acme.v1.Order',
        path: 'billing.city',
        segment: 'billing',
        segmentIndex: 0,
        parentMessage: 'acme.v1.Order',
        reason: 'non-message-intermediate',
        afterSource: { file: 'order.proto', line: 11 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'broken-field-mask-path',
        rootMessage: 'acme.v1.Order',
        path: 'shipping.city',
        segment: 'shipping',
        segmentIndex: 0,
        parentMessage: 'acme.v1.Order',
        reason: 'repeated-intermediate',
        afterSource: { file: 'order.proto', line: 10 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('allows repeated fields at the terminal position', () => {
    const before = inventory([
      message('acme.v1.Doc', [
        msgField('meta', 'acme.v1.Meta'),
        scalar('tags', { repeated: true }),
      ]),
      message('acme.v1.Meta', [scalar('labels', { repeated: true })]),
    ]);
    const after = inventory([
      message('acme.v1.Doc', [
        msgField('meta', 'acme.v1.Meta'),
        scalar('tags', { repeated: true }),
      ]),
      message('acme.v1.Meta', [scalar('labels', { repeated: true })]),
    ]);

    const result = diffProtobufFieldMaskPaths({
      before,
      after,
      paths: [pathEntry('acme.v1.Doc', 'tags'), pathEntry('acme.v1.Doc', 'meta.labels')],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles recursive message types traversed by a finite path', () => {
    const before = inventory([
      message('acme.v1.Node', [msgField('child', 'acme.v1.Node'), scalar('value')]),
    ]);
    const afterOk = inventory([
      message('acme.v1.Node', [msgField('child', 'acme.v1.Node'), scalar('value')]),
    ]);
    const afterRenamed = inventory([
      message('acme.v1.Node', [msgField('child', 'acme.v1.Node'), scalar('val')]),
    ]);

    const okResult = diffProtobufFieldMaskPaths({
      before,
      after: afterOk,
      paths: [pathEntry('acme.v1.Node', 'child.child.child.value')],
    });
    expect(okResult.status).toBe('compared');
    expect(okResult.diagnostics).toEqual([]);

    const brokenResult = diffProtobufFieldMaskPaths({
      before,
      after: afterRenamed,
      paths: [pathEntry('acme.v1.Node', 'child.child.child.value')],
    });
    expect(brokenResult.status).toBe('compared');
    expect(brokenResult.diagnostics).toEqual([
      {
        code: 'broken-field-mask-path',
        rootMessage: 'acme.v1.Node',
        path: 'child.child.child.value',
        segment: 'value',
        segmentIndex: 3,
        parentMessage: 'acme.v1.Node',
        reason: 'missing-field',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('distinguishes similar short names in different packages', () => {
    const before = inventory([
      message('alpha.v1.Envelope', [msgField('item', 'alpha.v1.Item')]),
      message('alpha.v1.Item', [scalar('title')]),
      message('beta.v1.Item', [scalar('code')]),
    ]);
    const after = inventory([
      message('alpha.v1.Envelope', [msgField('item', 'alpha.v1.Item')]),
      message('alpha.v1.Item', [scalar('heading')]),
      message('beta.v1.Item', [scalar('title')]),
    ]);

    const result = diffProtobufFieldMaskPaths({
      before,
      after,
      paths: [pathEntry('alpha.v1.Envelope', 'item.title')],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'broken-field-mask-path',
        rootMessage: 'alpha.v1.Envelope',
        path: 'item.title',
        segment: 'title',
        segmentIndex: 1,
        parentMessage: 'alpha.v1.Item',
        reason: 'missing-field',
      }),
    ]);
  });

  it('does not report formerly invalid paths as newly broken', () => {
    const before = inventory([
      message('acme.v1.Order', [
        scalar('summary'),
        msgField('lines', 'acme.v1.Line', { repeated: true }),
      ]),
      message('acme.v1.Line', [scalar('sku')]),
    ]);
    const after = inventory([
      message('acme.v1.Order', []),
      message('acme.v1.Line', [scalar('sku')]),
    ]);

    const result = diffProtobufFieldMaskPaths({
      before,
      after,
      paths: [
        pathEntry('acme.v1.Order', 'missing_field'),
        pathEntry('acme.v1.Order', 'summary.nested'),
        pathEntry('acme.v1.Order', 'lines.sku'),
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps missing descriptors, missing roots, and incomplete inventories inconclusive', () => {
    const completeWithMissingNested = inventory([
      message('acme.v1.Root', [msgField('nested', 'acme.v1.Missing')]),
    ]);
    const nestedResult = diffProtobufFieldMaskPaths({
      before: completeWithMissingNested,
      after: completeWithMissingNested,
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

    const missingRootResult = diffProtobufFieldMaskPaths({
      before: inventory([message('acme.v1.Root', [scalar('a')])]),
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

    const incompleteInvResult = diffProtobufFieldMaskPaths({
      before: inventory([message('acme.v1.Root', [scalar('a')])]),
      after: inventory([message('acme.v1.Root', [])], 'incomplete'),
      paths: [pathEntry('acme.v1.Root', 'a')],
    });
    expect(incompleteInvResult.status).toBe('inconclusive');
    expect(incompleteInvResult.diagnostics.map((d) => d.code)).toEqual([
      'inventory-incomplete',
      'incomplete-message',
    ]);

    const incompleteMsgResult = diffProtobufFieldMaskPaths({
      before: inventory([message('acme.v1.Root', [scalar('a')])]),
      after: inventory([message('acme.v1.Root', [], { incomplete: true })]),
      paths: [pathEntry('acme.v1.Root', 'a')],
    });
    expect(incompleteMsgResult.status).toBe('inconclusive');
    expect(incompleteMsgResult.diagnostics).toEqual([
      {
        code: 'incomplete-message',
        side: 'after',
        rootMessage: 'acme.v1.Root',
        path: 'a',
        messageFullName: 'acme.v1.Root',
        segment: 'a',
        segmentIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed, duplicate, and over-limit inputs', () => {
    const validMsg = message('acme.v1.Root', [scalar('a')]);
    const validInv = inventory([validMsg]);

    expect(() =>
      diffProtobufFieldMaskPaths({
        before: validInv,
        after: validInv,
        paths: [pathEntry('acme.v1.Root', 'a..b')],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      diffProtobufFieldMaskPaths({
        before: inventory([message('acme.v1.Root', [scalar('a'), scalar('a')])]),
        after: validInv,
        paths: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      diffProtobufFieldMaskPaths({
        before: validInv,
        after: validInv,
        paths: [pathEntry('acme.v1.Root', 'a'), pathEntry('acme.v1.Root', 'a')],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      diffProtobufFieldMaskPaths({
        before: inventory([message('acme.v1.Root', [scalar('a', { messageType: 'acme.v1.X' })])]),
        after: validInv,
        paths: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      diffProtobufFieldMaskPaths({
        before: inventory([
          message('acme.v1.Root', [{ name: 'child', kind: 'message', repeated: false }]),
        ]),
        after: validInv,
        paths: [],
      }),
    ).toThrow('invalid normalized input');

    const tooDeep = Array.from({ length: 33 }, (_, i) => `s${i}`).join('.');
    expect(() =>
      diffProtobufFieldMaskPaths({
        before: validInv,
        after: validInv,
        paths: [pathEntry('acme.v1.Root', tooDeep)],
      }),
    ).toThrow('invalid normalized input');
  });

  it('keeps diagnostic ordering stable under input reordering', () => {
    const before = inventory([message('acme.v1.Root', [scalar('b'), scalar('a')])]);
    const after = inventory([message('acme.v1.Root', [])]);

    const first = diffProtobufFieldMaskPaths({
      before,
      after,
      paths: [pathEntry('acme.v1.Root', 'b'), pathEntry('acme.v1.Root', 'a')],
    });
    const second = diffProtobufFieldMaskPaths({
      before,
      after,
      paths: [pathEntry('acme.v1.Root', 'a'), pathEntry('acme.v1.Root', 'b')],
    });
    expect(first).toEqual(second);
  });
});
