import { describe, expect, it } from 'vitest';
import { observeSymbolFile } from '../src/index.js';

const base = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  runId: '22222222-2222-4222-8222-222222222222',
  snapshotId: '33333333-3333-4333-8333-333333333333',
  headSha: 'a'.repeat(40),
  captureContentHash: 'b'.repeat(64),
  path: 'a.ts',
  content: '',
};

const resourceLimit = { reason: 'resource_limit', message: 'Symbol file resource_limit' };

describe('symbol file resource boundaries', () => {
  it('counts input UTF-8 bytes, including multibyte characters', async () => {
    // The comment delimiters occupy four bytes; each é occupies two.
    const exact = `/*${'é'.repeat(262142)}*/`;
    const over = `/*${'é'.repeat(262142)}x*/`;
    expect(Buffer.byteLength(exact)).toBe(524288);
    expect(Buffer.byteLength(over)).toBe(524289);
    expect((await observeSymbolFile({ ...base, content: exact })).symbols).toEqual([]);
    await expect(observeSymbolFile({ ...base, content: over })).rejects.toMatchObject(
      resourceLimit,
    );
  });

  it('counts path UTF-8 bytes before accepting a supported extension', async () => {
    const exact = `${'é'.repeat(2046)}x.ts`;
    const over = `${'é'.repeat(2046)}xx.ts`;
    expect(Buffer.byteLength(exact)).toBe(4096);
    expect(Buffer.byteLength(over)).toBe(4097);
    expect((await observeSymbolFile({ ...base, path: exact })).binding.path).toBe(exact);
    await expect(observeSymbolFile({ ...base, path: over })).rejects.toMatchObject(resourceLimit);
  });

  it('accepts a 1024-byte decoded identifier and rejects 1025 bytes', async () => {
    const exact = 'é'.repeat(512);
    const over = `${exact}a`;
    expect(Buffer.byteLength(exact)).toBe(1024);
    expect(Buffer.byteLength(over)).toBe(1025);
    const result = await observeSymbolFile({ ...base, content: `const ${exact}=0;` });
    expect(result.symbols.map((item) => item.label)).toEqual([exact]);
    await expect(observeSymbolFile({ ...base, content: `const ${over}=0;` })).rejects.toMatchObject(
      resourceLimit,
    );
  });

  it('accepts 1000 unique declarations and rejects the 1001st without partial output', async () => {
    const declarations = Array.from({ length: 1001 }, (_, i) => `v${i}=0`);
    const exact = await observeSymbolFile({
      ...base,
      content: `const ${declarations.slice(0, 1000).join(',')};`,
    });
    expect(exact.symbols).toHaveLength(1000);
    expect(new Set(exact.symbols.map((item) => item.label))).toEqual(
      new Set(Array.from({ length: 1000 }, (_, i) => `v${i}`)),
    );
    await expect(
      observeSymbolFile({ ...base, content: `const ${declarations.join(',')};` }),
    ).rejects.toMatchObject(resourceLimit);
  });

  it('counts SourceFile and EOF along with empty statements for the node limit', async () => {
    // Each semicolon is one EmptyStatement; SourceFile and EOF contribute two nodes.
    expect((await observeSymbolFile({ ...base, content: ';'.repeat(99998) })).symbols).toEqual([]);
    await expect(observeSymbolFile({ ...base, content: ';'.repeat(99999) })).rejects.toMatchObject(
      resourceLimit,
    );
  });

  it('counts the root and expression statement in the depth limit', async () => {
    // SourceFile -> ExpressionStatement -> 253 parentheses -> identifier is depth 256.
    const expression = (n: number) => `${'('.repeat(n)}x${')'.repeat(n)};`;
    expect((await observeSymbolFile({ ...base, content: expression(253) })).symbols).toEqual([]);
    await expect(observeSymbolFile({ ...base, content: expression(254) })).rejects.toMatchObject(
      resourceLimit,
    );
  });
});
