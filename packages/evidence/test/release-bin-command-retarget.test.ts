import { describe, expect, it } from 'vitest';
import {
  compareReleaseBinCommandRetargets,
  type ReleaseBinCommandSnapshot,
} from '../src/release-bin-command-retarget.js';

const snapshot = (
  packageName: string,
  bins: ReleaseBinCommandSnapshot['packages'][number]['bins'],
  files: string[],
  inventoryComplete = true,
): ReleaseBinCommandSnapshot => ({
  inventoryComplete: true,
  packages: [{ packageName, inventoryComplete, bins, files }],
});

const entry = (commandName: string, targetPath: string, line: number) => ({
  commandName,
  targetPath,
  sourceLocation: { filePath: 'package.json', line },
});

describe('release bin command retargets', () => {
  it('recognizes normalized scoped shorthand and explicit-map declarations, including equivalent paths', () => {
    const result = compareReleaseBinCommandRetargets({
      before: snapshot(
        '@acme/release-cli',
        [entry('release-cli', './dist/cli.js', 8)],
        ['dist/cli.js', 'dist/other.js'],
      ),
      after: snapshot(
        '@acme/release-cli',
        [entry('release-cli', 'dist/cli.js', 12)],
        ['dist/cli.js', 'dist/other.js'],
      ),
    });
    expect(result.status).toBe('complete');
    expect(result.retargets).toEqual([]);
  });

  it('reports a retained command redirected between shipped files with both source locations', () => {
    const result = compareReleaseBinCommandRetargets({
      before: snapshot(
        '@acme/release-cli',
        [entry('release', './dist/old.js', 5)],
        ['dist/old.js', 'dist/new.js'],
      ),
      after: snapshot(
        '@acme/release-cli',
        [entry('release', 'dist/new.js', 7)],
        ['dist/old.js', 'dist/new.js'],
      ),
    });
    expect(result.retargets).toEqual([
      {
        packageName: '@acme/release-cli',
        commandName: 'release',
        beforeTargetPath: 'dist/old.js',
        afterTargetPath: 'dist/new.js',
        beforeSourceLocation: { filePath: 'package.json', line: 5 },
        afterSourceLocation: { filePath: 'package.json', line: 7 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('separates missing targets, cross-package command collisions, and newly added aliases', () => {
    const result = compareReleaseBinCommandRetargets({
      before: {
        inventoryComplete: true,
        packages: [
          {
            packageName: 'pkg-a',
            inventoryComplete: true,
            bins: [entry('main', 'bin/main.js', 1)],
            files: ['bin/main.js'],
          },
          { packageName: 'pkg-b', inventoryComplete: true, bins: [], files: ['bin/b.js'] },
        ],
      },
      after: {
        inventoryComplete: true,
        packages: [
          {
            packageName: 'pkg-a',
            inventoryComplete: true,
            bins: [
              entry('main', 'bin/main.js', 2),
              entry('stale', 'bin/gone.js', 3),
              entry('alias', 'bin/main.js', 4),
            ],
            files: ['bin/main.js'],
          },
          {
            packageName: 'pkg-b',
            inventoryComplete: true,
            bins: [entry('main', 'bin/b.js', 4)],
            files: ['bin/b.js'],
          },
        ],
      },
    });
    expect(result.missingTargets.map((x) => x.commandName)).toEqual(['stale']);
    expect(result.collisions.map((x) => x.commandName)).toEqual(['main']);
    expect(result.newAliases.map((x) => x.commandName)).toEqual(['alias']);
    expect(result.retargets).toEqual([]);
  });

  it('reports each command in a complete two-command target swap', () => {
    const result = compareReleaseBinCommandRetargets({
      before: snapshot(
        'pkg',
        [entry('one', 'bin/one.js', 1), entry('two', 'bin/two.js', 2)],
        ['bin/one.js', 'bin/two.js'],
      ),
      after: snapshot(
        'pkg',
        [entry('one', 'bin/two.js', 3), entry('two', 'bin/one.js', 4)],
        ['bin/one.js', 'bin/two.js'],
      ),
    });
    expect(result.retargets.map((x) => x.commandName)).toEqual(['one', 'two']);
  });

  it('suppresses comparisons with incomplete inventories', () => {
    const result = compareReleaseBinCommandRetargets({
      before: snapshot(
        'pkg',
        [entry('one', 'bin/one.js', 1), entry('two', 'bin/two.js', 2)],
        ['bin/one.js', 'bin/two.js'],
      ),
      after: snapshot(
        'pkg',
        [entry('one', 'bin/two.js', 3), entry('two', 'bin/one.js', 4)],
        ['bin/one.js', 'bin/two.js'],
        false,
      ),
    });
    expect(result.status).toBe('inconclusive');
    expect(result.retargets).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-inventory',
        side: 'after',
        packageName: 'pkg',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed paths and duplicate package or command records', () => {
    for (const targetPath of ['../escape.js', '/absolute.js', 'dist\\cli.js', 'dist//cli.js']) {
      expect(() =>
        compareReleaseBinCommandRetargets({
          before: snapshot('pkg', [entry('cli', targetPath, 1)], []),
          after: snapshot('pkg', [], []),
        }),
      ).toThrow('invalid normalized input');
    }
    expect(() =>
      compareReleaseBinCommandRetargets({
        before: snapshot('pkg', [entry('cli', 'bin/a.js', 1)], []),
        after: {
          inventoryComplete: true,
          packages: [
            { packageName: 'pkg', inventoryComplete: true, bins: [], files: [] },
            { packageName: 'pkg', inventoryComplete: true, bins: [], files: [] },
          ],
        },
      }),
    ).toThrow('invalid normalized input');
  });
});
