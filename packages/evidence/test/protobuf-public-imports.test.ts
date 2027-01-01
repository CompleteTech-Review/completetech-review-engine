import { describe, expect, it } from 'vitest';
import { diffProtobufPublicImports } from '../src/protobuf-public-imports.js';

type File = {
  path: string;
  imports?: string[];
  publicImports?: string[];
  source?: { file: string; line: number };
};
const inventory = (
  files: File[],
  definitions: { id: string; path: string; source?: { file: string; line: number } }[],
  entries: string[],
  status: 'complete' | 'incomplete' | 'unknown' = 'complete',
) => ({ status, revision: 'rev1', files, definitions, entries });
const diff = (before: unknown, after: unknown) =>
  diffProtobufPublicImports({ before, after } as never);
const file = (path: string, imports: string[] = [], publicImports: string[] = []): File => ({
  path,
  imports,
  publicImports,
});

describe('protobuf public imports', () => {
  it('detects a public import becoming private with a deterministic prior path and references', () => {
    const before = inventory(
      [file('api.proto', ['types.proto'], ['types.proto']), file('types.proto')],
      [{ id: 'types', path: 'types.proto', source: { file: 'types.proto', line: 4 } }],
      ['api.proto'],
    );
    const after = inventory(
      [file('api.proto', ['types.proto']), file('types.proto')],
      [{ id: 'types', path: 'types.proto' }],
      ['api.proto'],
    );
    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'lost-public-import',
        targetId: 'types',
        previousPath: 'types.proto',
        entryPath: 'api.proto',
        beforeSource: { file: 'types.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('preserves coverage through alternate diamond paths and intermediate re-exports', () => {
    const before = inventory(
      [
        file('api.proto', ['left.proto', 'right.proto'], ['left.proto', 'right.proto']),
        file('left.proto', ['base.proto'], ['base.proto']),
        file('right.proto', ['base.proto'], ['base.proto']),
        file('base.proto', ['left.proto'], ['left.proto']),
      ],
      [{ id: 'base', path: 'base.proto' }],
      ['api.proto'],
    );
    const after = inventory(
      [
        file('api.proto', ['left.proto', 'right.proto'], ['left.proto', 'right.proto']),
        file('left.proto', ['middle.proto']),
        file('right.proto', ['middle.proto'], ['middle.proto']),
        file('middle.proto', ['renamed.proto'], ['renamed.proto']),
        file('renamed.proto'),
      ],
      [{ id: 'base', path: 'renamed.proto' }],
      ['api.proto'],
    );
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('ignores private-only edges, terminates cycles, and sorts lost targets by prior path', () => {
    const before = inventory(
      [
        file('api.proto', ['private.proto', 'z.proto', 'a.proto'], ['z.proto', 'a.proto']),
        file('private.proto', ['hidden.proto']),
        file('hidden.proto'),
        file('z.proto'),
        file('a.proto'),
      ],
      [
        { id: 'hidden', path: 'hidden.proto' },
        { id: 'z', path: 'z.proto' },
        { id: 'a', path: 'a.proto' },
      ],
      ['api.proto'],
    );
    const after = inventory(
      [
        file('api.proto', ['private.proto', 'z.proto', 'a.proto']),
        file('private.proto', ['hidden.proto']),
        file('hidden.proto'),
        file('z.proto'),
        file('a.proto'),
      ],
      [
        { id: 'hidden', path: 'hidden.proto' },
        { id: 'z', path: 'z.proto' },
        { id: 'a', path: 'a.proto' },
      ],
      ['api.proto'],
    );
    expect(
      diff(before, after).diagnostics
        .filter((diagnostic) => diagnostic.code === 'lost-public-import')
        .map((diagnostic) => diagnostic.previousPath),
    ).toEqual(['a.proto', 'z.proto']);
  });

  it('keeps revisions, source references, and reports incomplete inputs', () => {
    const before = {
      ...inventory(
        [file('api.proto', ['types.proto'], ['types.proto']), file('types.proto')],
        [{ id: 'types', path: 'types.proto' }],
        ['api.proto'],
      ),
      revision: 'abc123',
    };
    const after = {
      ...inventory(
        [file('api.proto', ['types.proto']), file('types.proto')],
        [{ id: 'types', path: 'types.proto' }],
        ['api.proto'],
        'incomplete',
      ),
      revision: 'def456',
    };
    const result = diff(before, after);
    expect(result.revisions).toEqual({ before: 'abc123', after: 'def456' });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics[0]).toMatchObject({ code: 'inventory-incomplete', side: 'after' });
    expect(result.diagnostics).toHaveLength(1);
  });

  it('rejects unresolved paths, duplicate identities, and inventory limit violations', () => {
    expect(() =>
      diff(
        inventory([file('api.proto', ['missing.proto'])], [], ['api.proto']),
        inventory([], [], []),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(inventory([file('a.proto'), file('a.proto')], [], []), inventory([], [], [])),
    ).toThrow('invalid normalized input');
    const tooMany = Array.from({ length: 1001 }, (_, i) => file(`f${i}.proto`));
    expect(() => diff(inventory(tooMany, [], []), inventory([], [], []))).toThrow(
      'invalid normalized input',
    );
  });
});
