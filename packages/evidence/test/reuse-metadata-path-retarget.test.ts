import { describe, expect, it } from 'vitest';
import {
  compareReuseMetadataPathRetargets,
  type ReuseMetadataInventory,
} from '../src/reuse-metadata-path-retarget.js';

const provenance = { origin: 'executed' as const, tool: 'reuse', version: '4.0.3' };
const licenses = ['MIT', 'Apache-2.0', 'GPL-2.0-only'];
const exceptions = ['Classpath-exception-2.0', 'LLVM-exception'];
function inventory(
  files: string[],
  bindings: { path: string; metadataSource: string }[],
  declarations: { source: string; expression: string }[],
  complete = true,
): ReuseMetadataInventory {
  return {
    files,
    bindings,
    declarations,
    knownLicenses: licenses,
    knownExceptions: exceptions,
    provenance,
    complete,
  };
}

describe('compareReuseMetadataPathRetargets', () => {
  it('treats reordered equivalent expressions and metadata movement as unchanged', () => {
    const result = compareReuseMetadataPathRetargets({
      before: inventory(
        ['src/a.ts'],
        [{ path: 'src/a.ts', metadataSource: 'src/a.ts.license' }],
        [{ source: 'src/a.ts.license', expression: 'MIT AND Apache-2.0' }],
      ),
      after: inventory(
        ['src/a.ts'],
        [{ path: 'src/a.ts', metadataSource: '.reuse/dep5' }],
        [{ source: '.reuse/dep5', expression: 'Apache-2.0 AND MIT' }],
      ),
    });
    expect(result.status).toBe('compared');
    expect(result.unchanged.map((item) => item.path)).toEqual(['src/a.ts']);
    expect(result.changed).toEqual([]);
  });

  it('reports a file-specific to shared source switch when the normalized expression changes', () => {
    const result = compareReuseMetadataPathRetargets({
      before: inventory(
        ['src/a.ts', 'src/b.ts'],
        [
          { path: 'src/a.ts', metadataSource: 'src/a.ts.license' },
          { path: 'src/b.ts', metadataSource: 'src/b.ts.license' },
        ],
        [
          { source: 'src/a.ts.license', expression: 'MIT' },
          { source: 'src/b.ts.license', expression: 'Apache-2.0' },
        ],
      ),
      after: inventory(
        ['src/a.ts', 'src/b.ts'],
        [
          { path: 'src/a.ts', metadataSource: '.reuse/dep5' },
          { path: 'src/b.ts', metadataSource: '.reuse/dep5' },
        ],
        [{ source: '.reuse/dep5', expression: 'MIT OR Apache-2.0' }],
      ),
    });
    expect(result.changed.map((item) => item.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result.changed[0]!.before.canonical).toBe('MIT');
    expect(result.changed[0]!.after.canonical).toBe('Apache-2.0 OR MIT');
  });

  it('keeps same basenames in different directories as separate identities', () => {
    const before = inventory(
      ['one/index.ts', 'two/index.ts'],
      [
        { path: 'one/index.ts', metadataSource: 'one/index.ts.license' },
        { path: 'two/index.ts', metadataSource: 'two/index.ts.license' },
      ],
      [
        { source: 'one/index.ts.license', expression: 'MIT' },
        { source: 'two/index.ts.license', expression: 'Apache-2.0' },
      ],
    );
    const after = inventory(
      ['one/index.ts', 'two/index.ts'],
      [
        { path: 'one/index.ts', metadataSource: 'one/index.ts.license' },
        { path: 'two/index.ts', metadataSource: 'two/index.ts.license' },
      ],
      [
        { source: 'one/index.ts.license', expression: 'MIT' },
        { source: 'two/index.ts.license', expression: 'Apache-2.0' },
      ],
    );
    const result = compareReuseMetadataPathRetargets({ before, after });
    expect(result.unchanged.map((item) => item.path)).toEqual(['one/index.ts', 'two/index.ts']);
  });

  it('detects a changed WITH exception', () => {
    const result = compareReuseMetadataPathRetargets({
      before: inventory(
        ['a.ts'],
        [{ path: 'a.ts', metadataSource: 'a.license' }],
        [{ source: 'a.license', expression: 'GPL-2.0-only WITH Classpath-exception-2.0' }],
      ),
      after: inventory(
        ['a.ts'],
        [{ path: 'a.ts', metadataSource: '.reuse/dep5' }],
        [{ source: '.reuse/dep5', expression: 'GPL-2.0-only WITH LLVM-exception' }],
      ),
    });
    expect(result.changed).toHaveLength(1);
  });

  it('treats a removed sidecar with an equivalent replacement as unchanged', () => {
    const result = compareReuseMetadataPathRetargets({
      before: inventory(
        ['a.ts'],
        [{ path: 'a.ts', metadataSource: 'a.ts.license' }],
        [{ source: 'a.ts.license', expression: 'MIT' }],
      ),
      after: inventory(
        ['a.ts'],
        [{ path: 'a.ts', metadataSource: 'COPYING' }],
        [{ source: 'COPYING', expression: 'MIT' }],
      ),
    });
    expect(result.unchanged).toHaveLength(1);
    expect(result.changed).toEqual([]);
  });

  it('records ambiguous and missing coverage, and does not infer changes from incomplete inventories', () => {
    const result = compareReuseMetadataPathRetargets({
      before: inventory(
        ['a.ts', 'b.ts'],
        [
          { path: 'a.ts', metadataSource: 'a.license' },
          { path: 'a.ts', metadataSource: 'other.license' },
        ],
        [
          { source: 'a.license', expression: 'MIT' },
          { source: 'other.license', expression: 'Apache-2.0' },
        ],
      ),
      after: inventory(
        ['a.ts', 'b.ts'],
        [{ path: 'a.ts', metadataSource: 'shared' }],
        [{ source: 'shared', expression: 'MIT' }],
        false,
      ),
    });
    expect(result.status).toBe('inconclusive');
    expect(result.inconclusive).toEqual([
      { path: 'a.ts', side: 'before', code: 'ambiguous-attribution' },
      { path: 'a.ts', side: 'after', code: 'missing-attribution' },
      { path: 'b.ts', side: 'before', code: 'missing-attribution' },
      { path: 'b.ts', side: 'after', code: 'missing-attribution' },
    ]);
    expect(result.diagnostics).toContainEqual({ side: 'after', code: 'incomplete-inventory' });
  });
});
