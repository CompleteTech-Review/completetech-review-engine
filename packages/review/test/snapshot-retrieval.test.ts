import fs from 'node:fs';
import net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createSnapshotRetrieval } from '../src/snapshot-retrieval.js';

describe('offline snapshot retrieval', () => {
  it('lists and reads only copied snapshot entries, even after caller mutation', async () => {
    const files = [
      { path: 'src/a.ts', content: 'first' },
      { path: 'README.md', content: 'second' },
    ];
    const tools = createSnapshotRetrieval(files);
    files[0]!.content = 'changed';
    files.push({ path: 'secret', content: 'outside' });
    expect(tools.list()).toEqual(['README.md', 'src/a.ts']);
    expect(tools.read('src/a.ts')).toBe('first');
    expect(tools.read('secret')).toBeUndefined();
    expect(
      await Promise.all([
        Promise.resolve(tools.read('README.md')),
        Promise.resolve(tools.read('src/a.ts')),
      ]),
    ).toEqual(['second', 'first']);
    expect(Object.keys(tools).sort()).toEqual(['list', 'read']);
  });

  it('rejects invalid and ambiguous snapshot paths and bounds', () => {
    for (const path of ['', '../secret', '/etc/passwd', 'a/../b', 'a//b', 'a\\b', './a', 'a\0b']) {
      expect(() => createSnapshotRetrieval([{ path, content: 'x' }])).toThrow();
    }
    expect(() =>
      createSnapshotRetrieval([
        { path: 'a', content: '1' },
        { path: 'a', content: '2' },
      ]),
    ).toThrow();
    expect(() =>
      createSnapshotRetrieval([{ path: 'a', content: 'x'.repeat(4 * 1024 * 1024 + 1) }]),
    ).toThrow();
  });

  it('does not invoke network or change the snapshot for denied requests', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const write = vi.spyOn(fs, 'writeFileSync');
    const connect = vi.spyOn(net, 'connect');
    try {
      const tools = createSnapshotRetrieval([{ path: 'safe', content: 'unchanged' }]);
      for (const path of ['../safe', '/safe', 'https://example.invalid/', 'missing', 'safe/..']) {
        expect(tools.read(path)).toBeUndefined();
      }
      expect(tools.list()).toEqual(['safe']);
      expect(tools.read('safe')).toBe('unchanged');
      expect(fetch).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
      write.mockRestore();
      connect.mockRestore();
    }
  });
});
