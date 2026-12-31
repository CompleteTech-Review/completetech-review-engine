import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_EXTENSION_COLLISIONS_VERSION,
  diffProtobufExtensionCollisions,
  type ProtobufExtension,
  type ProtobufExtensionInventory,
} from '../src/protobuf-extension-collisions.js';

const ext = (
  fullName: string,
  extendee: string,
  number: number,
  source?: { file: string; line: number },
): ProtobufExtension =>
  source ? { fullName, extendee, number, source } : { fullName, extendee, number };
const inventory = (
  extensions: ProtobufExtension[],
  status: ProtobufExtensionInventory['status'] = 'complete',
): ProtobufExtensionInventory => ({ status, extensions });
const diff = (before: unknown, after: unknown) =>
  diffProtobufExtensionCollisions({ before, after } as never);
const collision = (names: [string, string], classification: 'new' | 'pre-existing' = 'new') => ({
  code: 'extension-field-number-collision',
  classification,
  extendee: 'acme.v1.Message',
  number: 17,
  extensions: [{ fullName: names[0] }, { fullName: names[1] }],
  evidenceLevel: 'static_tool',
});

describe('protobuf extension collisions', () => {
  it('reports new collisions by extendee and number with declaring names and locations', () => {
    const result = diff(
      inventory([]),
      inventory([
        ext('acme.ext.first', 'acme.v1.Message', 17, { file: 'proto/a.proto', line: 12 }),
        ext('acme.ext.second', 'acme.v1.Message', 17, { file: 'proto/b.proto', line: 8 }),
      ]),
    );
    expect(result.validatorVersion).toBe(PROTOBUF_EXTENSION_COLLISIONS_VERSION);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        ...collision(['acme.ext.first', 'acme.ext.second']),
        extensions: [
          { fullName: 'acme.ext.first', source: { file: 'proto/a.proto', line: 12 } },
          { fullName: 'acme.ext.second', source: { file: 'proto/b.proto', line: 8 } },
        ],
      },
    ]);
  });

  it('keeps equal numbers on unrelated extendees separate', () => {
    const result = diff(
      inventory([]),
      inventory([
        ext('acme.ext.first', 'acme.v1.Message', 17),
        ext('acme.ext.second', 'beta.v1.Message', 17),
      ]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report renamed declarations when they do not coexist', () => {
    const result = diff(
      inventory([ext('acme.ext.old', 'acme.v1.Message', 17)]),
      inventory([ext('acme.ext.new', 'acme.v1.Message', 17)]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a conflict caused by a moved declaration', () => {
    const result = diff(
      inventory([
        ext('acme.ext.first', 'acme.v1.Message', 17),
        ext('acme.ext.moved', 'beta.v1.Message', 17),
      ]),
      inventory([
        ext('acme.ext.first', 'acme.v1.Message', 17),
        ext('acme.ext.moved', 'acme.v1.Message', 17),
      ]),
    );
    expect(result.diagnostics).toEqual([collision(['acme.ext.first', 'acme.ext.moved'])]);
  });

  it('reports all pairs for several conflicting declarations across files', () => {
    const entries = [
      ext('acme.ext.a', 'acme.v1.Message', 17),
      ext('acme.ext.b', 'acme.v1.Message', 17),
      ext('acme.ext.c', 'acme.v1.Message', 17),
    ];
    expect(diff(inventory([]), inventory(entries)).diagnostics).toEqual([
      collision(['acme.ext.a', 'acme.ext.b']),
      collision(['acme.ext.a', 'acme.ext.c']),
      collision(['acme.ext.b', 'acme.ext.c']),
    ]);
  });

  it('marks baseline collision pairs separately and repeated observations are idempotent', () => {
    const a = ext('acme.ext.a', 'acme.v1.Message', 17);
    const b = ext('acme.ext.b', 'acme.v1.Message', 17);
    const result = diff(inventory([a, b]), inventory([a, b, a]));
    expect(result.diagnostics).toEqual([collision(['acme.ext.a', 'acme.ext.b'], 'pre-existing')]);
  });

  it('makes incomplete import inventories inconclusive without asserting collision findings', () => {
    const result = diff(
      inventory([], 'incomplete'),
      inventory([
        ext('acme.ext.a', 'acme.v1.Message', 17),
        ext('acme.ext.b', 'acme.v1.Message', 17),
      ]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
      { code: 'incomplete-import-inventory', side: 'before', evidenceLevel: 'static_tool' },
    ]);
  });

  it('rejects inconsistent duplicate declaration metadata', () => {
    expect(() =>
      diff(
        inventory([]),
        inventory([
          ext('acme.ext.a', 'acme.v1.Message', 17),
          ext('acme.ext.a', 'beta.v1.Message', 17),
        ]),
      ),
    ).toThrow('invalid normalized input');
  });

  it.each([0, -1, 19000, 19999, 536870912, 1.5, Number.NaN])(
    'rejects invalid field number %s',
    (number) => {
      expect(() =>
        diff(inventory([]), inventory([ext('acme.ext.a', 'acme.v1.Message', number)])),
      ).toThrow('invalid normalized input');
    },
  );

  it('produces stable results under input permutation', () => {
    const entries = [
      ext('acme.ext.c', 'acme.v1.Message', 17),
      ext('acme.ext.a', 'acme.v1.Message', 17),
      ext('acme.ext.b', 'acme.v1.Message', 17),
    ];
    expect(diff(inventory([]), inventory(entries)).diagnostics).toEqual(
      diff(inventory([]), inventory([...entries].reverse())).diagnostics,
    );
  });
});
