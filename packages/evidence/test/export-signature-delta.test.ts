import { describe, expect, it } from 'vitest';
import { diffExportSignatures } from '../src/export-signature-delta.js';

const location = (path: string, line: number, column = 1) => ({ path, line, column });
const signature = (
  name: string,
  parameters: ('required' | 'optional' | 'rest')[],
  extra: Record<string, unknown> = {},
) => ({
  packageName: '@scope/pkg',
  entryPoint: '.',
  name,
  namespace: 'value' as const,
  resolution: 'single' as const,
  parameters,
  declaration: location('src/index.ts', 1),
  ...extra,
});
const diff = (before: unknown[], after: unknown[]) =>
  diffExportSignatures({ before, after } as never);

describe('export signature delta', () => {
  it('reports a newly required positional argument with the after declaration location', () => {
    const result = diff(
      [signature('run', ['required'], { declaration: location('src/old.ts', 4, 2) })],
      [signature('run', ['required', 'required'], { declaration: location('src/new.ts', 9, 3) })],
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'required-parameter-added',
        packageName: '@scope/pkg',
        entryPoint: '.',
        name: 'run',
        namespace: 'value',
        beforeMinimumArity: 1,
        afterMinimumArity: 2,
        declaration: location('src/new.ts', 9, 3),
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not report an optional trailing addition or an unchanged arity after renaming', () => {
    const result = diff(
      [signature('optional', ['required'])],
      [signature('optional', ['required', 'optional']), signature('renamed', ['required'])],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps the same export identity separate across packages and entry points', () => {
    const before = [signature('run', ['required'])];
    const after = [
      signature('run', ['required', 'required']),
      signature('run', ['required'], { packageName: '@scope/other' }),
      signature('run', ['required'], { entryPoint: './subpath' }),
    ];
    expect(
      diff(before, after).diagnostics.map((item) => [item.packageName, item.entryPoint]),
    ).toEqual([['@scope/pkg', '.']]);
  });

  it('ignores type-only exports and unresolved re-exports and overload sets', () => {
    const before = [
      signature('typeOnly', ['required'], { namespace: 'type' }),
      signature('reexport', ['required']),
      signature('overloaded', ['required']),
    ];
    const after = [
      signature('typeOnly', ['required', 'required'], { namespace: 'type' }),
      signature('reexport', ['required', 'required'], { resolution: 'unresolved-reexport' }),
      signature('overloaded', ['required', 'required'], { resolution: 'overloads' }),
    ];
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('leaves unsupported rest and non-trailing optional layouts inconclusive', () => {
    expect(
      diff(
        [signature('rest', ['required']), signature('layout', ['required'])],
        [
          signature('rest', ['required', 'rest']),
          signature('layout', ['required', 'optional', 'required']),
        ],
      ).diagnostics,
    ).toEqual([]);
  });

  it('sorts diagnostics and tolerates duplicate identical observations', () => {
    const first = signature('zeta', ['required']);
    const second = signature('alpha', []);
    const result = diff(
      [first, first, second],
      [
        signature('zeta', ['required', 'required']),
        signature('zeta', ['required', 'required']),
        signature('alpha', ['required']),
      ],
    );
    expect(result.diagnostics.map((item) => item.name)).toEqual(['alpha', 'zeta']);
  });

  it('keeps unsupported optional layouts inconclusive and rejects conflicting duplicates', () => {
    expect(
      diff(
        [signature('run', ['required', 'optional', 'required'])],
        [signature('run', ['required', 'required', 'required'])],
      ).diagnostics,
    ).toEqual([]);
    expect(() =>
      diff([signature('run', ['required']), signature('run', ['required', 'required'])], []),
    ).toThrow('invalid normalized input');
  });
});
