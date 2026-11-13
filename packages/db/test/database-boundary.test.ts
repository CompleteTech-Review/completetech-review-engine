import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('rejects an actual app database-driver import while allowing the data package', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const require = createRequire(import.meta.url);
  const config = require(join(root, '.dependency-cruiser.cjs')) as {
    forbidden: Array<{ name: string }>;
  };
  const rule = config.forbidden.find((item) => item.name === 'no-direct-db-outside-data-package');
  expect(rule).toBeDefined();
  const directory = mkdtempSync(join(tmpdir(), 'ctr-db-boundary-'));
  try {
    mkdirSync(join(directory, 'node_modules'));
    symlinkSync(join(root, 'packages/db/node_modules/pg'), join(directory, 'node_modules/pg'));
    writeFileSync(
      join(directory, 'rules.cjs'),
      `module.exports = ${JSON.stringify({ forbidden: [rule], options: { doNotFollow: { path: 'node_modules' } } })};`,
    );
    for (const path of ['apps/api/probe.js', 'packages/db/probe.js']) {
      mkdirSync(join(directory, path, '..'), { recursive: true });
      writeFileSync(
        join(directory, path),
        'import { Pool } from "pg"; export const pool = new Pool();\n',
      );
      const result = spawnSync(
        join(root, 'node_modules/.bin/depcruise'),
        [path, '--config', 'rules.cjs', '--output-type', 'err'],
        { cwd: directory, encoding: 'utf8' },
      );
      if (path.startsWith('apps/')) {
        expect(result.status, result.stderr + result.stdout).toBe(1);
        expect(result.stdout).toContain('no-direct-db-outside-data-package');
      } else {
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('no dependency violations found');
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
