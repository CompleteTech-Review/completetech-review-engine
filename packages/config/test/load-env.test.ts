import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnvFile } from '../src/load-env.js';

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length > 0) {
    cleanup.pop()?.();
  }
});

describe('loadEnvFile', () => {
  it('returns false when the file does not exist', () => {
    expect(loadEnvFile(join(tmpdir(), 'ctr-env-does-not-exist'))).toBe(false);
  });

  it('loads values from an existing file without overwriting the ambient value rules', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-env-'));
    const file = join(dir, '.env');
    writeFileSync(file, 'CTR_CONFIG_TEST_VALUE=from-file\n', 'utf8');
    cleanup.push(() => {
      delete process.env['CTR_CONFIG_TEST_VALUE'];
      rmSync(dir, { recursive: true, force: true });
    });

    expect(loadEnvFile(file)).toBe(true);
    expect(process.env['CTR_CONFIG_TEST_VALUE']).toBe('from-file');
  });
});
