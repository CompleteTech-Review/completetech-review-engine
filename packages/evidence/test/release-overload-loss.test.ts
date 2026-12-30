import { describe, expect, it } from 'vitest';
import { compareReleaseOverloadLoss } from '../src/release-overload-loss.js';

const group = (
  exportedName: string,
  signatures: { identity: string; role?: 'overload' | 'implementation' }[],
  extra: Record<string, unknown> = {},
) => ({
  packageName: '@scope/pkg',
  subpath: '.',
  exportedName,
  callableKind: 'function' as const,
  extraction: 'resolved' as const,
  declarationsComplete: true,
  signatures: signatures.map(({ identity, role = 'overload' }) => ({ identity, role })),
  ...extra,
});
const inventory = (declarations: unknown[], extra: Record<string, unknown> = {}) => ({
  packageName: '@scope/pkg',
  inventoryComplete: true,
  declarations,
  ...extra,
});
const compare = (base: unknown, head: unknown) =>
  compareReleaseOverloadLoss({ base, head } as never);

describe('release overload loss', () => {
  it('reports disappeared signatures when an unchanged exported callable retains alternatives', () => {
    const result = compare(
      inventory([group('open', [{ identity: 'sig-a' }, { identity: 'sig-b' }])]),
      inventory([group('open', [{ identity: 'sig-b' }])]),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'overload-lost',
        packageName: '@scope/pkg',
        subpath: '.',
        exportedName: 'open',
        callableKind: 'function',
        lostSignatureIdentity: 'sig-a',
        alternativesRemain: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores signature order changes and reports no loss for added signatures', () => {
    expect(
      compare(
        inventory([group('open', [{ identity: 'sig-a' }, { identity: 'sig-b' }])]),
        inventory([
          group('open', [{ identity: 'sig-c' }, { identity: 'sig-b' }, { identity: 'sig-a' }]),
        ]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('detects a dropped constructor overload', () => {
    const result = compare(
      inventory([
        group('Widget', [{ identity: 'new-1' }, { identity: 'new-2' }], {
          callableKind: 'constructor',
        }),
      ]),
      inventory([group('Widget', [{ identity: 'new-1' }], { callableKind: 'constructor' })]),
    );
    expect(
      result.diagnostics
        .filter((item) => item.code === 'overload-lost')
        .map((item) => [item.callableKind, item.lostSignatureIdentity]),
    ).toEqual([['constructor', 'new-2']]);
  });

  it('keeps same exported names separate under different subpaths', () => {
    const result = compare(
      inventory([
        group('open', [{ identity: 'root-old' }]),
        group('open', [{ identity: 'sub-old' }], { subpath: './sub' }),
      ]),
      inventory([
        group('open', [{ identity: 'root-old' }]),
        group('open', [{ identity: 'sub-new' }], { subpath: './sub' }),
      ]),
    );
    expect(
      result.diagnostics
        .filter((item) => item.code === 'overload-lost')
        .map((item) => [item.subpath, item.lostSignatureIdentity]),
    ).toEqual([['./sub', 'sub-old']]);
  });

  it('omits complete export removals and implementation-only signatures', () => {
    const result = compare(
      inventory([
        group('gone', [{ identity: 'gone-a' }]),
        group('open', [
          { identity: 'public-a' },
          { identity: 'implementation-a', role: 'implementation' },
        ]),
      ]),
      inventory([group('open', [{ identity: 'public-a' }])]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('marks ambiguous extraction inconclusive and suppresses that group comparison', () => {
    const result = compare(
      inventory([group('open', [{ identity: 'sig-a' }])]),
      inventory([group('open', [{ identity: 'sig-b' }], { extraction: 'ambiguous' })]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-extraction',
        packageName: '@scope/pkg',
        subpath: '.',
        exportedName: 'open',
        callableKind: 'function',
        side: 'head',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks incomplete declarations and incomplete inventory inconclusive', () => {
    const result = compare(
      inventory([group('open', [{ identity: 'sig-a' }], { declarationsComplete: false })]),
      inventory([group('open', [{ identity: 'sig-b' }])], { inventoryComplete: false }),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'incomplete-declarations',
      'incomplete-inventory',
    ]);
  });

  it('rejects duplicate declaration groups and malformed bounded inventories', () => {
    const duplicate = group('open', [{ identity: 'sig-a' }]);
    expect(() => compare(inventory([duplicate, duplicate]), inventory([]))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(inventory([group('open', [{ identity: 'bad identity' }])]), inventory([])),
    ).toThrow('invalid normalized input');
  });
});
