import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeReferenceCheckpoint } from './support/reference-checkpoint.js';

describe('reference checkpoint', () => {
  it('retains a private valid checkpoint and preserves it when the next value is too large', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-reference-checkpoint-'));
    const path = join(dir, 'checkpoint.json');
    try {
      writeReferenceCheckpoint(path, { phase: 'initial', incomplete: true });
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(() => writeReferenceCheckpoint(path, { data: 'x'.repeat(1_000_000) })).toThrow();
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ phase: 'initial', incomplete: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
