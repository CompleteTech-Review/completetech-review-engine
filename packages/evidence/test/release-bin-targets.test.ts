import { describe, expect, it } from 'vitest';
import { RELEASE_BIN_TARGETS_VERSION, checkReleaseBinTargets } from '../src/release-bin-targets.js';

const pkg = (overrides: Record<string, unknown> = {}) => ({
  packageName: 'example',
  inventoryComplete: true,
  commands: [] as unknown[],
  packedFiles: [] as string[],
  ...overrides,
});

const command = (name: string, targetPath: string) => ({ name, targetPath });
const check = (base: unknown, head: unknown) => checkReleaseBinTargets({ base, head } as never);

describe('release bin targets', () => {
  it('accepts a valid retarget using relative packed paths', () => {
    const result = check(
      pkg({ commands: [command('tool', './dist/old.js')], packedFiles: ['dist/old.js'] }),
      pkg({ commands: [command('tool', 'dist/new.js')], packedFiles: ['./dist/new.js'] }),
    );
    expect(result).toEqual({
      validatorVersion: RELEASE_BIN_TARGETS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports removed commands separately from missing retained and added targets', () => {
    const result = check(
      pkg({
        commands: [command('gone', './dist/gone.js'), command('keep', './dist/old.js')],
        packedFiles: ['dist/gone.js', 'dist/old.js'],
      }),
      pkg({
        commands: [command('added', './dist/added.js'), command('keep', './dist/new.js')],
        packedFiles: [],
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        command: 'added',
        targetPath: 'dist/added.js',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-target',
        packageName: 'example',
        command: 'keep',
        targetPath: 'dist/new.js',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-command',
        packageName: 'example',
        command: 'gone',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('allows distinct aliases to share one packed binary', () => {
    const result = check(
      pkg({ commands: [command('one', './bin/run.js')], packedFiles: ['bin/run.js'] }),
      pkg({
        commands: [command('one', './bin/run.js'), command('two', './bin/run.js')],
        packedFiles: ['bin/run.js'],
      }),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('treats command names and packed paths as case-sensitive', () => {
    const result = check(
      pkg({ commands: [command('Tool', './Bin/run.js')], packedFiles: ['Bin/run.js'] }),
      pkg({ commands: [command('tool', './bin/run.js')], packedFiles: ['Bin/run.js'] }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        command: 'tool',
        targetPath: 'bin/run.js',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-command',
        packageName: 'example',
        command: 'Tool',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('makes no completeness claims when either inventory is incomplete', () => {
    const result = check(
      pkg({ commands: [command('old', './old.js')], packedFiles: ['old.js'] }),
      pkg({ inventoryComplete: false, commands: [command('new', './missing.js')] }),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-inventory',
        packageName: 'example',
        side: 'head',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('orders diagnostics deterministically regardless of input order', () => {
    const base = pkg({ commands: [command('z', './z.js'), command('a', './a.js')] });
    const first = pkg({ commands: [command('z', './z.js'), command('a', './a.js')] });
    const second = pkg({ commands: [command('a', './a.js'), command('z', './z.js')] });
    expect(check(base, first)).toEqual(check(base, second));
  });

  it('rejects duplicate identities, malformed inventories, and unsafe paths', () => {
    expect(() =>
      check(pkg(), pkg({ commands: [command('x', './a'), command('x', './b')] })),
    ).toThrow('invalid normalized input');
    for (const bad of ['../escape', './bin/../x', '/tmp/x', 'bin\\x', 'https://x/y', './']) {
      expect(() => check(pkg(), pkg({ commands: [command('x', bad)] }))).toThrow(
        'invalid normalized input',
      );
    }
    expect(() => check(pkg(), pkg({ commands: [command('bad/name', './x')] }))).toThrow(
      'invalid normalized input',
    );
    expect(() => check(pkg({ packageName: 'a' }), pkg({ packageName: 'b' }))).toThrow(
      'invalid normalized input',
    );
    expect(() => check(pkg(), pkg({ inventoryComplete: 'yes' }))).toThrow(
      'invalid normalized input',
    );
  });
});
