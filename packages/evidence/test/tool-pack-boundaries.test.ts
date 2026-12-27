import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { AdmittedToolSnapshot as RunnerSnapshot } from '../src/tool-pack-runner.js';
import type { AdmittedToolSnapshot as PublicSnapshot } from '../src/index.js';

it('keeps runtime and runner free of circular dependencies, including type imports', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  expect(() =>
    execFileSync(
      './node_modules/.bin/depcruise',
      [
        'packages/evidence/src/runtime.ts',
        'packages/evidence/src/tool-pack-runner.ts',
        '--config',
        '.dependency-cruiser.cjs',
      ],
      { cwd: root, encoding: 'utf8', stdio: 'pipe' },
    ),
  ).not.toThrow();
});

it('retains the snapshot type through the runner and package exports', () => {
  const snapshot: RunnerSnapshot = {
    tenantId: 'tenant',
    reviewRunId: 'review',
    headSha: 'head',
    snapshotId: 'snapshot',
    contentHash: 'hash',
  };
  const exported: PublicSnapshot = snapshot;
  expect(exported).toEqual(snapshot);
});
