import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { IForbiddenRuleType } from 'dependency-cruiser';
import { expect, it } from 'vitest';

it('rejects an actual app database-driver import while allowing the data package', async () => {
  // Keep startup inside the test's deadline, but load the real analyzer only once
  // instead of starting a separate CLI and rediscovering its dependencies per probe.
  const { cruise } = await import('dependency-cruiser');
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const require = createRequire(import.meta.url);
  const config = require(join(root, '.dependency-cruiser.cjs')) as {
    forbidden: Array<IForbiddenRuleType>;
  };
  const rule = config.forbidden.find((item) => item.name === 'no-direct-db-outside-data-package');
  expect(rule).toBeDefined();
  const directory = mkdtempSync(join(tmpdir(), 'ctr-db-boundary-'));
  try {
    mkdirSync(join(directory, 'node_modules'));
    symlinkSync(join(root, 'packages/db/node_modules/pg'), join(directory, 'node_modules/pg'));
    if (!rule) throw new Error('Missing database boundary rule');
    for (const path of ['apps/api/probe.js', 'packages/db/probe.js']) {
      mkdirSync(join(directory, path, '..'), { recursive: true });
      writeFileSync(
        join(directory, path),
        'import { Pool } from "pg"; export const pool = new Pool();\n',
      );
      const result = await cruise([path], {
        baseDir: directory,
        validate: true,
        ruleSet: { forbidden: [rule] },
        doNotFollow: { path: 'node_modules' },
        outputType: 'err',
      });
      if (path.startsWith('apps/')) {
        expect(result.exitCode, String(result.output)).toBe(1);
        expect(result.output).toContain('no-direct-db-outside-data-package');
      } else {
        expect(result.exitCode, String(result.output)).toBe(0);
        expect(result.output).toContain('no dependency violations found');
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
