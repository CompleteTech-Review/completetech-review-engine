import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkProofFile, proofs } from './installation-proofs.js';

const dir = mkdtempSync(join(tmpdir(), 'installation-proofs-'));
try {
  const report = join(dir, 'results.json');
  const pattern = Object.values(proofs)
    .flat()
    .map((title) => title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const run = spawnSync(
    'pnpm',
    [
      'exec',
      'vitest',
      'run',
      ...Object.keys(proofs).map((name) => `test/${name}`),
      '--maxWorkers=2',
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${report}`,
      '-t',
      pattern,
    ],
    { stdio: 'inherit', env: { ...process.env, CTR_FIXTURE_TESTS: '1' } },
  );
  if (run.status !== 0) throw new Error('PostgreSQL proof run failed');
  checkProofFile(report);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
