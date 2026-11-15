import { createHash } from 'node:crypto';
import { constants, type PathLike } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeEvaluationRuntime } from '../src/provenance.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    readdir: vi.fn(actual.readdir),
    readFile: vi.fn(actual.readFile),
    realpath: vi.fn(actual.realpath),
  };
});

const roots: string[] = [];
const actual = await vi.importActual<typeof fs>('node:fs/promises');

afterEach(async () => {
  vi.mocked(fs.lstat).mockReset().mockImplementation(actual.lstat);
  vi.mocked(fs.open).mockReset().mockImplementation(actual.open);
  vi.mocked(fs.readdir).mockReset().mockImplementation(actual.readdir);
  vi.mocked(fs.readFile).mockReset().mockImplementation(actual.readFile);
  vi.mocked(fs.realpath).mockReset().mockImplementation(actual.realpath);
  await Promise.all(
    roots.splice(0).map((root) => actual.rm(root, { recursive: true, force: true })),
  );
});

async function fixture() {
  const root = await actual.mkdtemp(join(tmpdir(), 'ctr-eval-provenance-'));
  roots.push(root);
  const executable = join(root, 'executable');
  const outside = join(root, 'outside');
  await actual.mkdir(executable);
  await actual.mkdir(outside);
  // The three installed package roots share this isolated tree in this test only.
  vi.mocked(fs.realpath).mockImplementation((async (path: PathLike) => {
    return String(path).startsWith('/proc/self/fd/') ? actual.realpath(path) : executable;
  }) as typeof fs.realpath);
  return { root, executable, outside };
}

describe('descriptor-anchored executable observations', () => {
  it('hashes the exact bounded executable bytes in stable sorted order', async () => {
    const f = await fixture();
    await actual.writeFile(join(f.executable, 'runner.js'), 'export const answer = 7;\n');
    await actual.writeFile(join(f.executable, 'ignored.d.ts'), 'ignored');
    const expected = createHash('sha256');
    const content = 'export const answer = 7;\n';
    for (const name of ['evaluation', 'review', 'core']) {
      expected.update(name).update('\0').update('runner.js').update('\0');
      expected
        .update(String(Buffer.byteLength(content)))
        .update('\0')
        .update(content)
        .update('\0');
    }
    await expect(observeEvaluationRuntime()).resolves.toMatchObject({
      executableDigest: expected.digest('hex'),
      nodeVersion: process.version,
    });
  });

  it('never reads a symlink target when a checked file name is replaced before reading', async () => {
    const f = await fixture();
    const file = join(f.executable, 'runner.js');
    const secret = 'private-executable-bytes';
    await actual.writeFile(file, 'export const safe = 7;\n');
    await actual.writeFile(join(f.outside, 'private'), secret);
    let swapped = false;
    const handles: fs.FileHandle[] = [];
    const swap = async (): Promise<void> => {
      if (swapped) return;
      swapped = true;
      await actual.rename(file, join(f.executable, 'saved'));
      await actual.symlink(join(f.outside, 'private'), file);
    };
    // Exercise the same attack boundary for both the former pathname reader and
    // the descriptor reader: replace the name after its initial observation.
    vi.mocked(fs.lstat).mockImplementation((async (path: PathLike) => {
      const result = await actual.lstat(path);
      if (String(path) === file) await swap();
      return result;
    }) as typeof fs.lstat);
    vi.mocked(fs.open).mockImplementation((async (path, flags, mode) => {
      const handle = await actual.open(path, flags, mode);
      handles.push(handle);
      if (String(path).endsWith('/runner.js')) await swap();
      return handle;
    }) as typeof fs.open);
    const observed: string[] = [];
    vi.mocked(fs.readFile).mockImplementation((async (path: Parameters<typeof fs.readFile>[0]) => {
      const value = await actual.readFile(path);
      observed.push(value.toString());
      return value;
    }) as typeof fs.readFile);
    await expect(observeEvaluationRuntime()).rejects.toThrow();
    expect(swapped).toBe(true);
    expect(observed).not.toContain(secret);
    for (const handle of handles) {
      await expect(handle.stat()).rejects.toMatchObject({ code: 'EBADF' });
    }
  });

  it('rejects a directory replaced by an external symlink after enumeration', async () => {
    const f = await fixture();
    const child = join(f.executable, 'child');
    await actual.mkdir(child);
    await actual.writeFile(join(child, 'runner.js'), 'safe');
    await actual.writeFile(join(f.outside, 'runner.js'), 'private');
    let swapped = false;
    vi.mocked(fs.readdir).mockImplementation((async (path: PathLike) => {
      const entries = await actual.readdir(path, { withFileTypes: true });
      if (!swapped && entries.some((entry) => entry.name === 'child')) {
        swapped = true;
        await actual.rename(child, join(f.executable, 'saved'));
        await actual.symlink(f.outside, child);
      }
      return entries;
    }) as unknown as typeof fs.readdir);
    const observed: string[] = [];
    vi.mocked(fs.readFile).mockImplementation((async (path: Parameters<typeof fs.readFile>[0]) => {
      const value = await actual.readFile(path);
      observed.push(value.toString());
      return value;
    }) as typeof fs.readFile);
    await expect(observeEvaluationRuntime()).rejects.toThrow();
    expect(swapped).toBe(true);
    expect(observed).not.toContain('private');
  });

  it('rejects an executable FIFO before any potentially blocking read', async () => {
    const f = await fixture();
    const fifo = join(f.executable, 'runner.js');
    const { execFileSync } = await import('node:child_process');
    execFileSync('mkfifo', [fifo]);
    // A nonblocking descriptor is part of the boundary, not a timeout escape.
    vi.mocked(fs.open).mockImplementation((async (path, flags, mode) => {
      if (String(path).endsWith('/runner.js')) {
        expect((Number(flags) & constants.O_NONBLOCK) !== 0).toBe(true);
      }
      return actual.open(path, flags, mode);
    }) as typeof fs.open);
    await expect(observeEvaluationRuntime()).rejects.toThrow();
  });
});
