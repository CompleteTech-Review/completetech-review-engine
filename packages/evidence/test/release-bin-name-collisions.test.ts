import { describe, expect, it } from 'vitest';
import {
  RELEASE_BIN_NAME_COLLISIONS_VERSION,
  compareReleaseBinNameCollisions,
  type CompareReleaseBinNameCollisionsInput,
  type ReleaseBinPackageInventory,
} from '../src/release-bin-name-collisions.js';

const pkg = (
  packageName: string,
  bins: Array<{ commandName: string; targetPath: string }>,
  inventoryComplete = true,
): ReleaseBinPackageInventory => ({
  packageName,
  inventoryComplete,
  bins,
});

const snapshot = (packages: ReleaseBinPackageInventory[], inventoryComplete = true) => ({
  inventoryComplete,
  packages,
});

const compare = (input: CompareReleaseBinNameCollisionsInput) =>
  compareReleaseBinNameCollisions(input);

describe('release bin name collisions', () => {
  it('detects a newly competing provider within a declared consumer group', () => {
    const result = compare({
      before: snapshot([
        pkg('pkg-a', [{ commandName: 'ctr', targetPath: './dist/a.js' }]),
        pkg('pkg-b', []),
      ]),
      after: snapshot([
        pkg('pkg-a', [{ commandName: 'ctr', targetPath: './dist/a.js' }]),
        pkg('pkg-b', [{ commandName: 'ctr', targetPath: './dist/b.js' }]),
      ]),
      consumers: [{ name: 'cli-app', membershipComplete: true, packages: ['pkg-a', 'pkg-b'] }],
    });

    expect(result).toEqual({
      validatorVersion: RELEASE_BIN_NAME_COLLISIONS_VERSION,
      status: 'complete',
      diagnostics: [],
      newCollisions: [
        {
          consumer: 'cli-app',
          commandName: 'ctr',
          beforeProviders: [{ packageName: 'pkg-a', targetPath: 'dist/a.js' }],
          afterProviders: [
            { packageName: 'pkg-a', targetPath: 'dist/a.js' },
            { packageName: 'pkg-b', targetPath: 'dist/b.js' },
          ],
          addedProviders: ['pkg-b'],
          evidenceLevel: 'static_tool',
        },
      ],
      persistingCollisions: [],
      targetChanges: [],
    });
  });

  it('separates a single package target change from collisions', () => {
    const result = compare({
      before: snapshot([pkg('pkg-a', [{ commandName: 'ctr', targetPath: './dist/old.js' }])]),
      after: snapshot([pkg('pkg-a', [{ commandName: 'ctr', targetPath: './dist/new.js' }])]),
      consumers: [{ name: 'cli-app', membershipComplete: true, packages: ['pkg-a'] }],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.newCollisions).toEqual([]);
    expect(result.persistingCollisions).toEqual([]);
    expect(result.targetChanges).toEqual([
      {
        consumer: 'cli-app',
        commandName: 'ctr',
        packageName: 'pkg-a',
        beforeTargetPath: 'dist/old.js',
        afterTargetPath: 'dist/new.js',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports an existing collision persisting separately from new collisions', () => {
    const result = compare({
      before: snapshot([
        pkg('pkg-a', [{ commandName: 'tool', targetPath: './bin/a.js' }]),
        pkg('pkg-b', [{ commandName: 'tool', targetPath: './bin/b.js' }]),
      ]),
      after: snapshot([
        pkg('pkg-a', [{ commandName: 'tool', targetPath: './bin/a-v2.js' }]),
        pkg('pkg-b', [{ commandName: 'tool', targetPath: './bin/b.js' }]),
      ]),
      consumers: [{ name: 'ops', membershipComplete: true, packages: ['pkg-a', 'pkg-b'] }],
    });

    expect(result.status).toBe('complete');
    expect(result.newCollisions).toEqual([]);
    expect(result.persistingCollisions).toEqual([
      {
        consumer: 'ops',
        commandName: 'tool',
        beforeProviders: [
          { packageName: 'pkg-a', targetPath: 'bin/a.js' },
          { packageName: 'pkg-b', targetPath: 'bin/b.js' },
        ],
        afterProviders: [
          { packageName: 'pkg-a', targetPath: 'bin/a-v2.js' },
          { packageName: 'pkg-b', targetPath: 'bin/b.js' },
        ],
        addedProviders: [],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.targetChanges).toEqual([]);
  });

  it('reports several providers and detects a third newly competing provider', () => {
    const result = compare({
      before: snapshot([
        pkg('pkg-a', [{ commandName: 'lint', targetPath: './bin/a.js' }]),
        pkg('pkg-b', [{ commandName: 'lint', targetPath: './bin/b.js' }]),
      ]),
      after: snapshot([
        pkg('pkg-c', [{ commandName: 'lint', targetPath: './bin/c.js' }]),
        pkg('pkg-a', [{ commandName: 'lint', targetPath: './bin/a.js' }]),
        pkg('pkg-b', [{ commandName: 'lint', targetPath: './bin/b.js' }]),
      ]),
      consumers: [
        { name: 'mono', membershipComplete: true, packages: ['pkg-c', 'pkg-b', 'pkg-a'] },
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.persistingCollisions).toEqual([]);
    expect(result.newCollisions).toEqual([
      {
        consumer: 'mono',
        commandName: 'lint',
        beforeProviders: [
          { packageName: 'pkg-a', targetPath: 'bin/a.js' },
          { packageName: 'pkg-b', targetPath: 'bin/b.js' },
        ],
        afterProviders: [
          { packageName: 'pkg-a', targetPath: 'bin/a.js' },
          { packageName: 'pkg-b', targetPath: 'bin/b.js' },
          { packageName: 'pkg-c', targetPath: 'bin/c.js' },
        ],
        addedProviders: ['pkg-c'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles aliases within one package without self-collision and matches exact names only', () => {
    const result = compare({
      before: snapshot([
        pkg('pkg-a', [
          { commandName: 'alpha', targetPath: './dist/cli.js' },
          { commandName: 'alpha-alias', targetPath: './dist/cli.js' },
        ]),
      ]),
      after: snapshot([
        pkg('pkg-a', [
          { commandName: 'alpha', targetPath: './dist/cli.js' },
          { commandName: 'alpha-alias', targetPath: './dist/cli.js' },
        ]),
        pkg('pkg-b', [
          { commandName: 'Alpha', targetPath: './dist/other.js' },
          { commandName: 'alpha-alias', targetPath: './dist/other.js' },
        ]),
      ]),
      consumers: [{ name: 'app', membershipComplete: true, packages: ['pkg-a', 'pkg-b'] }],
    });

    expect(result.status).toBe('complete');
    expect(result.newCollisions).toEqual([
      {
        consumer: 'app',
        commandName: 'alpha-alias',
        beforeProviders: [{ packageName: 'pkg-a', targetPath: 'dist/cli.js' }],
        afterProviders: [
          { packageName: 'pkg-a', targetPath: 'dist/cli.js' },
          { packageName: 'pkg-b', targetPath: 'dist/other.js' },
        ],
        addedProviders: ['pkg-b'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('retains scoped package identities as distinct providers', () => {
    const result = compare({
      before: snapshot([
        pkg('@acme/cli', [{ commandName: 'deploy', targetPath: './dist/index.js' }]),
        pkg('@other/cli', []),
      ]),
      after: snapshot([
        pkg('@acme/cli', [{ commandName: 'deploy', targetPath: './dist/index.js' }]),
        pkg('@other/cli', [{ commandName: 'deploy', targetPath: './dist/index.js' }]),
      ]),
      consumers: [{ name: 'svc', membershipComplete: true, packages: ['@acme/cli', '@other/cli'] }],
    });

    expect(result.status).toBe('complete');
    expect(result.newCollisions).toEqual([
      {
        consumer: 'svc',
        commandName: 'deploy',
        beforeProviders: [{ packageName: '@acme/cli', targetPath: 'dist/index.js' }],
        afterProviders: [
          { packageName: '@acme/cli', targetPath: 'dist/index.js' },
          { packageName: '@other/cli', targetPath: 'dist/index.js' },
        ],
        addedProviders: ['@other/cli'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not assume unrelated consumer sets or workspace packages are installed together', () => {
    const result = compare({
      before: snapshot([pkg('pkg-a', [{ commandName: 'run', targetPath: './dist/a.js' }])]),
      after: snapshot([
        pkg('pkg-a', [{ commandName: 'run', targetPath: './dist/a.js' }]),
        pkg('pkg-b', [{ commandName: 'run', targetPath: './dist/b.js' }]),
        pkg('pkg-unused', [{ commandName: 'run', targetPath: './dist/unused.js' }]),
      ]),
      consumers: [
        { name: 'frontend', membershipComplete: true, packages: ['pkg-a'] },
        { name: 'backend', membershipComplete: true, packages: ['pkg-b'] },
      ],
    });

    expect(result).toEqual({
      validatorVersion: RELEASE_BIN_NAME_COLLISIONS_VERSION,
      status: 'complete',
      diagnostics: [],
      newCollisions: [],
      persistingCollisions: [],
      targetChanges: [],
    });
  });

  it('marks snapshots with incomplete inventories as inconclusive and suppresses findings', () => {
    const result = compare({
      before: snapshot([pkg('pkg-a', [{ commandName: 'cli', targetPath: './dist/a.js' }])], false),
      after: snapshot([
        pkg('pkg-a', [{ commandName: 'cli', targetPath: './dist/a.js' }]),
        pkg('pkg-b', [{ commandName: 'cli', targetPath: './dist/b.js' }]),
      ]),
      consumers: [{ name: 'app', membershipComplete: true, packages: ['pkg-a', 'pkg-b'] }],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.newCollisions).toEqual([]);
    expect(result.persistingCollisions).toEqual([]);
    expect(result.targetChanges).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-snapshot-inventory',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks incomplete consumer membership and incomplete package inventories inconclusive per consumer', () => {
    const result = compare({
      before: snapshot([
        pkg('pkg-a', [{ commandName: 'cli', targetPath: './dist/a.js' }]),
        pkg('pkg-b', [{ commandName: 'cli', targetPath: './dist/b.js' }], false),
        pkg('pkg-c', [{ commandName: 'ok', targetPath: './dist/c.js' }]),
      ]),
      after: snapshot([
        pkg('pkg-a', [{ commandName: 'cli', targetPath: './dist/a.js' }]),
        pkg('pkg-b', [{ commandName: 'cli', targetPath: './dist/b.js' }]),
        pkg('pkg-c', [{ commandName: 'ok', targetPath: './dist/c2.js' }]),
      ]),
      consumers: [
        { name: 'partial-members', membershipComplete: false, packages: ['pkg-a'] },
        { name: 'partial-pkg', membershipComplete: true, packages: ['pkg-a', 'pkg-b'] },
        { name: 'complete-group', membershipComplete: true, packages: ['pkg-c'] },
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.newCollisions).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-consumer-membership',
        consumer: 'partial-members',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'incomplete-package-inventory',
        consumer: 'partial-pkg',
        packageName: 'pkg-b',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.targetChanges).toEqual([
      {
        consumer: 'complete-group',
        commandName: 'ok',
        packageName: 'pkg-c',
        beforeTargetPath: 'dist/c.js',
        afterTargetPath: 'dist/c2.js',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects duplicate records and invalid normalized input', () => {
    const duplicatePkg = {
      before: snapshot([
        pkg('pkg-a', [{ commandName: 'cli', targetPath: './dist/a.js' }]),
        pkg('pkg-a', [{ commandName: 'cli', targetPath: './dist/b.js' }]),
      ]),
      after: snapshot([]),
      consumers: [],
    };
    expect(() => compare(duplicatePkg)).toThrow('invalid normalized input');

    const duplicateBin = {
      before: snapshot([
        pkg('pkg-a', [
          { commandName: 'cli', targetPath: './dist/a.js' },
          { commandName: 'cli', targetPath: './dist/b.js' },
        ]),
      ]),
      after: snapshot([]),
      consumers: [],
    };
    expect(() => compare(duplicateBin)).toThrow('invalid normalized input');

    const duplicateConsumer = {
      before: snapshot([]),
      after: snapshot([]),
      consumers: [
        { name: 'app', membershipComplete: true, packages: [] },
        { name: 'app', membershipComplete: true, packages: [] },
      ],
    };
    expect(() => compare(duplicateConsumer)).toThrow('invalid normalized input');

    const duplicateMember = {
      before: snapshot([]),
      after: snapshot([]),
      consumers: [{ name: 'app', membershipComplete: true, packages: ['pkg-a', 'pkg-a'] }],
    };
    expect(() => compare(duplicateMember)).toThrow('invalid normalized input');

    const unsafePath = {
      before: snapshot([pkg('pkg-a', [{ commandName: 'cli', targetPath: '../escape.js' }])]),
      after: snapshot([]),
      consumers: [],
    };
    expect(() => compare(unsafePath)).toThrow('invalid normalized input');
  });

  it('produces deterministic output regardless of input order', () => {
    const base = compare({
      before: snapshot([
        pkg('pkg-b', [{ commandName: 'z', targetPath: './b.js' }]),
        pkg('pkg-a', [{ commandName: 'a', targetPath: './a.js' }]),
      ]),
      after: snapshot([
        pkg('pkg-c', [{ commandName: 'a', targetPath: './c.js' }]),
        pkg('pkg-a', [{ commandName: 'a', targetPath: './a.js' }]),
        pkg('pkg-b', [
          { commandName: 'z', targetPath: './b2.js' },
          { commandName: 'a', targetPath: './b.js' },
        ]),
      ]),
      consumers: [
        { name: 'zeta', membershipComplete: true, packages: ['pkg-b', 'pkg-a'] },
        { name: 'alpha', membershipComplete: true, packages: ['pkg-c', 'pkg-a', 'pkg-b'] },
      ],
    });

    const reordered = compare({
      before: snapshot([
        pkg('pkg-a', [{ commandName: 'a', targetPath: './a.js' }]),
        pkg('pkg-b', [{ commandName: 'z', targetPath: './b.js' }]),
      ]),
      after: snapshot([
        pkg('pkg-b', [
          { commandName: 'a', targetPath: './b.js' },
          { commandName: 'z', targetPath: './b2.js' },
        ]),
        pkg('pkg-a', [{ commandName: 'a', targetPath: './a.js' }]),
        pkg('pkg-c', [{ commandName: 'a', targetPath: './c.js' }]),
      ]),
      consumers: [
        { name: 'alpha', membershipComplete: true, packages: ['pkg-b', 'pkg-c', 'pkg-a'] },
        { name: 'zeta', membershipComplete: true, packages: ['pkg-a', 'pkg-b'] },
      ],
    });

    expect(reordered).toEqual(base);
  });
});
