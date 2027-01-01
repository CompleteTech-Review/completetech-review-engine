import { describe, expect, it } from 'vitest';
import {
  extractAnchors,
  FingerprintAnchorError,
  validateAnchorFiles,
  type AnchorSpec,
} from '../src/fingerprint-anchor.js';
import type { ReviewFile } from '../src/types.js';

function expectContentFreeError(
  error: unknown,
  code: 'INVALID_INPUT' | 'RESOURCE_LIMIT',
  secret?: string,
) {
  expect(error).toBeInstanceOf(FingerprintAnchorError);
  expect((error as FingerprintAnchorError).code).toBe(code);
  if (secret) {
    expect(String(error)).not.toContain(secret);
  }
}

describe('anchor worker input consistency', () => {
  it('captures file content once so validation, line counts and worker agree', async () => {
    const path = 'src/moved.ts';
    const validContent = 'export function f() { return eval(1); }\n';
    let pathReads = 0;
    let contentReads = 0;
    const dynamicFile = {} as ReviewFile;
    Object.defineProperty(dynamicFile, 'path', {
      enumerable: true,
      get() {
        pathReads++;
        return pathReads === 1 ? path : 'src/changed.ts';
      },
    });
    Object.defineProperty(dynamicFile, 'content', {
      enumerable: true,
      get() {
        contentReads++;
        return contentReads === 1 ? validContent : '// extra\n// extra\nconst broken = ;\n';
      },
    });

    const spec: AnchorSpec = { file: path, rule: 'security/no-eval', line: 1 };
    const [dynamicResult] = await extractAnchors([dynamicFile], [spec]);
    const [frozenResult] = await extractAnchors(
      [Object.freeze({ path, content: validContent })],
      [Object.freeze({ ...spec })],
    );

    expect(pathReads).toBe(1);
    expect(contentReads).toBe(1);
    expect(dynamicResult).toEqual(frozenResult);
  }, 20_000);

  it('captures requested line and rule once and preserves optional fields', async () => {
    const path = 'src/spec.ts';
    const content = 'export function f(x: string) { eval(x); eval(x); }\n';
    let fileReads = 0;
    let ruleReads = 0;
    let lineReads = 0;
    let columnReads = 0;
    let discriminatorReads = 0;

    const dynamicSpec = {} as AnchorSpec;
    Object.defineProperty(dynamicSpec, 'file', {
      enumerable: true,
      get() {
        fileReads++;
        return fileReads === 1 ? path : 'src/other.ts';
      },
    });
    Object.defineProperty(dynamicSpec, 'rule', {
      enumerable: true,
      get() {
        ruleReads++;
        return ruleReads === 1 ? 'security/no-eval' : 'generic';
      },
    });
    Object.defineProperty(dynamicSpec, 'line', {
      enumerable: true,
      get() {
        lineReads++;
        return lineReads === 1 ? 1 : 99;
      },
    });
    Object.defineProperty(dynamicSpec, 'column', {
      enumerable: true,
      get() {
        columnReads++;
        return columnReads === 1 ? 32 : 1;
      },
    });
    Object.defineProperty(dynamicSpec, 'discriminator', {
      enumerable: true,
      get() {
        discriminatorReads++;
        return discriminatorReads === 1 ? 'first-eval' : 'mutated-eval';
      },
    });

    const frozenFile = Object.freeze({ path, content });
    const frozenSpec = Object.freeze({
      file: path,
      rule: 'security/no-eval',
      line: 1,
      column: 32,
      discriminator: 'first-eval',
    });

    const [dynamicResult] = await extractAnchors([frozenFile], [dynamicSpec]);
    const [frozenResult] = await extractAnchors([frozenFile], [frozenSpec]);

    expect(fileReads).toBe(1);
    expect(ruleReads).toBe(1);
    expect(lineReads).toBe(1);
    expect(columnReads).toBe(1);
    expect(discriminatorReads).toBe(1);
    expect(dynamicResult).toEqual(frozenResult);
  }, 20_000);

  it('compares a valid moved statement with its frozen equivalent through the local worker', async () => {
    const path = 'src/anchor-move.ts';
    const original = 'export function run(x: string) { eval(x); }\n';
    const moved = '// header note\n\nexport function run(x: string) { eval(x); }\n';

    const [originalAnchor] = await extractAnchors(
      [Object.freeze({ path, content: original })],
      [Object.freeze({ file: path, rule: 'security/no-eval', line: 1 })],
    );

    let contentReads = 0;
    let lineReads = 0;
    let ruleReads = 0;
    const movedFile = {} as ReviewFile;
    Object.defineProperty(movedFile, 'path', { enumerable: true, value: path });
    Object.defineProperty(movedFile, 'content', {
      enumerable: true,
      get() {
        contentReads++;
        return contentReads === 1 ? moved : original;
      },
    });
    const movedSpec = {} as AnchorSpec;
    Object.defineProperty(movedSpec, 'file', { enumerable: true, value: path });
    Object.defineProperty(movedSpec, 'rule', {
      enumerable: true,
      get() {
        ruleReads++;
        return ruleReads === 1 ? 'security/no-eval' : 'generic';
      },
    });
    Object.defineProperty(movedSpec, 'line', {
      enumerable: true,
      get() {
        lineReads++;
        return lineReads === 1 ? 3 : 1;
      },
    });

    const [dynamicMoved] = await extractAnchors([movedFile], [movedSpec]);
    const [frozenMoved] = await extractAnchors(
      [Object.freeze({ path, content: moved })],
      [Object.freeze({ file: path, rule: 'security/no-eval', line: 3 })],
    );

    expect(dynamicMoved).toEqual(frozenMoved);
    expect(dynamicMoved?.line).toBe(3);
    expect(dynamicMoved?.anchor).toBe(originalAnchor?.anchor);
  }, 25_000);

  it('ignores custom iterators on files and specs arrays', async () => {
    const path = 'src/iter.ts';
    const content = 'export function f() { return eval(1); }\n';
    const files: ReviewFile[] = [{ path, content }];
    const specs: AnchorSpec[] = [{ file: path, rule: 'security/no-eval', line: 1 }];
    let fileIteratorCalls = 0;
    let specIteratorCalls = 0;

    Object.defineProperty(files, Symbol.iterator, {
      value() {
        fileIteratorCalls++;
        throw new Error('SENTINEL_FILE_ITERATOR');
      },
    });
    Object.defineProperty(specs, Symbol.iterator, {
      value() {
        specIteratorCalls++;
        throw new Error('SENTINEL_SPEC_ITERATOR');
      },
    });

    expect(() => validateAnchorFiles(files)).not.toThrow();
    const [result] = await extractAnchors(files, specs);
    const [frozenResult] = await extractAnchors(
      [Object.freeze({ path, content })],
      [Object.freeze({ file: path, rule: 'security/no-eval', line: 1 })],
    );

    expect(fileIteratorCalls).toBe(0);
    expect(specIteratorCalls).toBe(0);
    expect(result).toEqual(frozenResult);
  }, 20_000);

  it('rejects sparse arrays with holes in files and specs', async () => {
    const sparseFiles = new Array<ReviewFile>(1);
    const sparseSpecs = new Array<AnchorSpec>(1);
    const validFiles = [{ path: 'src/ok.ts', content: 'eval(1);\n' }];
    const validSpecs = [{ file: 'src/ok.ts', rule: 'security/no-eval', line: 1 }];

    try {
      validateAnchorFiles(sparseFiles);
      expect.unreachable('expected validateAnchorFiles to reject sparse array');
    } catch (error) {
      expectContentFreeError(error, 'INVALID_INPUT');
    }

    expectContentFreeError(
      await extractAnchors(sparseFiles, validSpecs).catch((e: unknown) => e),
      'INVALID_INPUT',
    );
    expectContentFreeError(
      await extractAnchors(validFiles, sparseSpecs).catch((e: unknown) => e),
      'INVALID_INPUT',
    );
  });

  it('rejects duplicate paths captured once', async () => {
    const path = 'src/dup.ts';
    let secondPathReads = 0;
    const secondFile = {
      content: 'eval(2);\n',
      get path() {
        secondPathReads++;
        return secondPathReads === 1 ? path : 'src/unique.ts';
      },
    };
    const files: ReviewFile[] = [{ path, content: 'eval(1);\n' }, secondFile];

    try {
      validateAnchorFiles(files);
      expect.unreachable('expected validateAnchorFiles to reject duplicate paths');
    } catch (error) {
      expectContentFreeError(error, 'INVALID_INPUT');
    }
    expect(secondPathReads).toBe(1);

    secondPathReads = 0;
    expectContentFreeError(
      await extractAnchors(files, [{ file: path, rule: 'security/no-eval', line: 1 }]).catch(
        (e: unknown) => e,
      ),
      'INVALID_INPUT',
    );
    expect(secondPathReads).toBe(1);
  });

  it('converts unreadable entries into typed content-free errors', async () => {
    const secret = 'SENTINEL_READ_FAILURE';
    const throwingFile = {} as ReviewFile;
    Object.defineProperty(throwingFile, 'path', {
      enumerable: true,
      get() {
        throw new Error(secret);
      },
    });
    const throwingContent = {
      path: 'src/throw.ts',
      get content(): string {
        throw new Error(secret);
      },
    };
    const throwingSpec = {
      file: 'src/ok.ts',
      rule: 'security/no-eval',
      get line(): number {
        throw new Error(secret);
      },
    };
    const throwingLengthFiles = new Proxy([] as ReviewFile[], {
      get(target, prop, receiver) {
        if (prop === 'length') throw new Error(secret);
        return Reflect.get(target, prop, receiver);
      },
    });
    const validFiles = [{ path: 'src/ok.ts', content: 'eval(1);\n' }];
    const validSpecs = [{ file: 'src/ok.ts', rule: 'security/no-eval', line: 1 }];

    for (const badFiles of [[throwingFile], [throwingContent], throwingLengthFiles]) {
      try {
        validateAnchorFiles(badFiles);
        expect.unreachable('expected validateAnchorFiles to throw');
      } catch (error) {
        expectContentFreeError(error, 'INVALID_INPUT', secret);
      }
      expectContentFreeError(
        await extractAnchors(badFiles, validSpecs).catch((e: unknown) => e),
        'INVALID_INPUT',
        secret,
      );
    }

    expectContentFreeError(
      await extractAnchors(validFiles, [throwingSpec]).catch((e: unknown) => e),
      'INVALID_INPUT',
      secret,
    );
  });

  it('leaves full admission capacity available after rejected requests', async () => {
    const path = 'src/cap.ts';
    const validFiles = [{ path, content: 'export function f() { return eval(1); }\n' }];
    const validSpecs = [{ file: path, rule: 'security/no-eval', line: 1 }];

    const rejected = [
      extractAnchors(new Array<ReviewFile>(1), validSpecs).catch((e: unknown) => e),
      extractAnchors(
        [
          { path, content: 'eval(1);' },
          { path, content: 'eval(2);' },
        ],
        validSpecs,
      ).catch((e: unknown) => e),
      extractAnchors(validFiles, new Array<AnchorSpec>(1)).catch((e: unknown) => e),
      extractAnchors(validFiles, [
        {
          file: path,
          get rule(): string {
            throw new Error('boom');
          },
        },
      ]).catch((e: unknown) => e),
    ];
    for (const req of rejected) {
      expectContentFreeError(await req, 'INVALID_INPUT');
    }

    const admittedBatch = await Promise.all(
      Array.from({ length: 4 }, () => extractAnchors(validFiles, validSpecs)),
    );
    expect(admittedBatch).toHaveLength(4);
    for (const entry of admittedBatch) {
      expect(entry).toHaveLength(1);
      expect(entry[0]?.line).toBe(1);
    }
  }, 25_000);
});
