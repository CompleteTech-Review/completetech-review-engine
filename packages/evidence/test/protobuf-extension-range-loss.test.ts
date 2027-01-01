import { describe, expect, it } from 'vitest';
import {
  diffProtobufExtensionRangeLoss,
  type ProtobufExtensionRangeInventory,
  type ProtobufExtensionRangeMessage,
} from '../src/protobuf-extension-range-loss.js';

const message = (
  fullName: string,
  extensionRanges: ProtobufExtensionRangeMessage['extensionRanges'] = [],
  extra: Partial<ProtobufExtensionRangeMessage> = {},
): ProtobufExtensionRangeMessage => ({ fullName, extensionRanges, ...extra });
const inventory = (
  messages: ProtobufExtensionRangeMessage[],
  status: ProtobufExtensionRangeInventory['status'] = 'complete',
): ProtobufExtensionRangeInventory => ({ status, messages });
const diff = (before: ProtobufExtensionRangeInventory, after: ProtobufExtensionRangeInventory) =>
  diffProtobufExtensionRangeLoss({ before, after });

describe('protobuf extension range loss', () => {
  it('treats an adjacent split as equivalent after normalizing coverage', () => {
    expect(
      diff(
        inventory([message('acme.v1.Record', [{ start: 10, end: 20 }])]),
        inventory([
          message('acme.v1.Record', [
            { start: 10, end: 14 },
            { start: 14, end: 20 },
          ]),
        ]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('sorts and unions overlapping caller ranges before subtraction', () => {
    expect(
      diff(
        inventory([
          message('acme.Record', [
            { start: 4, end: 8 },
            { start: 1, end: 5 },
          ]),
        ]),
        inventory([message('acme.Record', [{ start: 1, end: 8 }])]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports exact removed spans and preserves the before range source', () => {
    expect(
      diff(
        inventory([
          message('acme.v1.Record', [
            { start: 10, end: 20, source: { file: 'record.proto', line: 4 } },
          ]),
        ]),
        inventory([
          message('acme.v1.Record', [
            { start: 10, end: 14 },
            { start: 15, end: 20 },
          ]),
        ]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'removed-extension-range',
        fullName: 'acme.v1.Record',
        start: 14,
        end: 15,
        beforeSource: { file: 'record.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps source references from each range after adjacent coverage is merged', () => {
    expect(
      diff(
        inventory([
          message('acme.Record', [
            { start: 10, end: 14, source: { file: 'record.proto', line: 3 } },
            { start: 14, end: 20, source: { file: 'record.proto', line: 4 } },
          ]),
        ]),
        inventory([message('acme.Record', [{ start: 10, end: 14 }])]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'removed-extension-range',
        fullName: 'acme.Record',
        start: 14,
        end: 20,
        beforeSource: { file: 'record.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('clips subtraction at either endpoint and ignores added coverage', () => {
    const result = diff(
      inventory([message('acme.Edge', [{ start: 5, end: 10 }])]),
      inventory([
        message('acme.Edge', [
          { start: 2, end: 6 },
          { start: 8, end: 13 },
        ]),
      ]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-extension-range',
        fullName: 'acme.Edge',
        start: 6,
        end: 8,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches full names when packages share a short message name', () => {
    const result = diff(
      inventory([
        message('alpha.Record', [{ start: 1, end: 3 }]),
        message('beta.Record', [{ start: 1, end: 3 }]),
      ]),
      inventory([
        message('alpha.Record', [{ start: 1, end: 2 }]),
        message('beta.Record', [{ start: 1, end: 3 }]),
      ]),
    );
    expect(
      result.diagnostics
        .filter((item) => item.code === 'removed-extension-range')
        .map((item) => [item.fullName, item.start, item.end]),
    ).toEqual([['alpha.Record', 2, 3]]);
  });

  it('keeps results inconclusive for unknown or incomplete descriptors', () => {
    expect(
      diff(
        inventory([message('acme.Record', [{ start: 1, end: 5 }])], 'unknown'),
        inventory([message('acme.Record', [], { incomplete: true })]),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'inventory-unknown', side: 'before' },
        { code: 'incomplete-message', fullName: 'acme.Record', side: 'after' },
      ],
    });
  });

  it('does not infer losses from incomplete descriptors and rejects invalid ranges', () => {
    expect(
      diff(
        inventory([message('acme.Record', [{ start: 1, end: 5 }], { incomplete: true })]),
        inventory([message('acme.Record')]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'incomplete-message',
        fullName: 'acme.Record',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);

    for (const ranges of [
      [{ start: 0, end: 1 }],
      [{ start: 2, end: 2 }],
      [{ start: 1.5, end: 3 }],
      [{ start: 1, end: 536870913 }],
    ]) {
      expect(() => diff(inventory([message('acme.Bad', ranges)]), inventory([]))).toThrow(
        'invalid normalized input',
      );
    }
  });
});
