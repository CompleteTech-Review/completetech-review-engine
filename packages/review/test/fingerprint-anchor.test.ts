import { describe, expect, it } from 'vitest';
import {
  extractAnchors,
  FingerprintAnchorError,
  validateAnchorFiles,
} from '../src/fingerprint-anchor.js';

describe('source anchors', () => {
  const path = 'src/a.ts';
  // Sequential workers each retain their five-second production deadline.
  it('normalizes literal line endings without erasing semantic differences', async () => {
    for (const literal of [(e: string) => `\`a${e}b\``, (e: string) => `"a\\${e}b"`]) {
      const anchors = [];
      for (const e of ['\n', '\r\n', '\r']) {
        const [a] = await extractAnchors(
          [{ path, content: `function f() { eval(${literal(e)}); }` }],
          [{ file: path, rule: 'security/no-eval' }],
          true,
        );
        anchors.push(a?.anchor);
      }
      expect(new Set(anchors).size).toBe(1);
    }
    const [a] = await extractAnchors(
      [{ path, content: 'eval("a")' }],
      [{ file: path, rule: 'security/no-eval' }],
      true,
    );
    const [b] = await extractAnchors(
      [{ path, content: 'eval("b")' }],
      [{ file: path, rule: 'security/no-eval' }],
      true,
    );
    expect(a?.anchor).not.toBe(b?.anchor);
  }, 50_000);
  it('ignores body-less signatures in implementation scope uniqueness', async () => {
    const evalAnchor = async (content: string) => {
      const [result] = await extractAnchors(
        [{ path, content }],
        [{ file: path, rule: 'security/no-eval' }],
        true,
      );
      expect(result?.anchor).toBeTruthy();
      return result?.anchor;
    };
    const functionAnchor = await evalAnchor('function f(x: any) { eval(x); }');
    const methodAnchor = await evalAnchor('class C { f(x: any) { eval(x); } }');
    for (const [expected, after] of [
      [functionAnchor, 'declare function f(x: string): void; function f(x: any) { eval(x); }'],
      [methodAnchor, 'class C { f(x: string): void; f(x: number): void; f(x: any) { eval(x); } }'],
      [
        functionAnchor,
        'function f(x: string): void; function f(x: number): void; function f(x: any) { eval(x); }',
      ],
    ] as const) {
      expect(await evalAnchor(after)).toBe(expected);
    }
  }, 35_000);
  it('anchors named class member implementations', async () => {
    for (const member of [
      'constructor(x: string) { eval(x); }',
      '#m(x: string) { eval(x); }',
      'f = (x: string) => eval(x);',
    ]) {
      const [a] = await extractAnchors(
        [{ path, content: `class C { ${member} }` }],
        [{ file: path, rule: 'security/no-eval' }],
        true,
      );
      expect(a?.anchor).toBeTruthy();
    }
  }, 20_000);
  it('counts only LF for locations while preserving lexical parsing', async () => {
    const [expected] = await extractAnchors(
      [{ path, content: 'bar();' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    expect(expected?.anchor).toBeTruthy();
    for (const separator of ['\r', '\u2028', '\u2029']) {
      const files = [{ path, content: `/* ${separator} */ foo();\nbar();` }];
      const [selected] = await extractAnchors(files, [{ file: path, rule: 'generic', line: 2 }]);
      expect(selected?.anchor).toBe(expected?.anchor);
      expect(selected?.line).toBe(2);
    }
  }, 35_000);
  it('rejects an oversized canonical anchor with a typed content-free error', async () => {
    const error = await extractAnchors(
      [{ path, content: `eval([${'1,'.repeat(40000)}1])` }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FingerprintAnchorError);
    expect(String(error)).toContain('RESOURCE_LIMIT');
  });
  it('distinguishes scope and literal independently', async () => {
    const files = [
      { path, content: 'function a() { eval(1); eval(2); }\nfunction b() { eval(1); }' },
    ];
    const anchors = await extractAnchors(files, [
      { file: path, rule: 'security/no-eval', line: 1, column: 16 },
      { file: path, rule: 'security/no-eval', line: 1, column: 25 },
      { file: path, rule: 'security/no-eval', line: 2 },
    ]);
    expect(anchors[0]?.anchor).not.toBe(anchors[1]?.anchor);
    expect(anchors[0]?.anchor).not.toBe(anchors[2]?.anchor);
  });
  it('rejects anonymous and duplicate named scopes and parse diagnostics', async () => {
    for (const content of [
      'const f = () => { [1].map(() => eval(1)); };',
      'function f() { eval(1); }\nfunction f() { eval(2); }',
      'class C { ["f"] = () => eval(1); }',
      'class C { #f() { eval(1); } #f() { eval(2); } }',
      'function f() { eval(1); }\nconst broken = ;',
    ]) {
      await expect(
        extractAnchors([{ path, content }], [{ file: path, rule: 'security/no-eval', line: 1 }]),
      ).rejects.toThrow('UNANCHORABLE');
    }
  }, 30_000);
  it('rejects excessive AST node counts and depth', async () => {
    for (const content of [
      `const x = [${'1,'.repeat(100001)}1];`,
      `eval(${'('.repeat(300)}1${')'.repeat(300)});`,
    ]) {
      await expect(
        extractAnchors([{ path, content }], [{ file: path, rule: 'security/no-eval' }], true),
      ).rejects.toThrow('RESOURCE_LIMIT');
    }
  }, 20_000);
  it('detects bare and optional eval, but not parenthesized eval', async () => {
    for (const [content, found] of [
      ['eval(1)', true],
      ['eval?.(1)', true],
      ['(eval)(1)', false],
    ] as const) {
      const [anchor] = await extractAnchors(
        [{ path, content }],
        [{ file: path, rule: 'security/no-eval' }],
        true,
      );
      expect(Boolean(anchor)).toBe(found);
    }
  }, 20_000);
  it.each([
    ['rule length', { file: path, rule: 'r'.repeat(1025), line: 1 }],
    ['zero line', { file: path, rule: 'generic', line: 0 }],
    ['fractional line', { file: path, rule: 'generic', line: 1.5 }],
    ['zero column', { file: path, rule: 'generic', line: 1, column: 0 }],
    ['fractional column', { file: path, rule: 'generic', line: 1, column: 1.5 }],
  ])('rejects invalid host %s before worker admission', async (_name, spec) => {
    const error = await extractAnchors([{ path, content: 'foo();' }], [spec]).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(FingerprintAnchorError);
    expect((error as FingerprintAnchorError).code).toBe('INVALID_INPUT');
  });
  it('classifies bounded parser call-stack exhaustion as a resource limit', async () => {
    const content = `eval(${'('.repeat(12000)}1${')'.repeat(12000)});`;
    await expect(
      extractAnchors([{ path, content }], [{ file: path, rule: 'security/no-eval', line: 1 }]),
    ).rejects.toMatchObject({ code: 'RESOURCE_LIMIT' });
  }, 20000);
  it('rejects 101 files before starting a worker', () => {
    expect(() =>
      validateAnchorFiles(
        Array.from({ length: 101 }, (_, i) => ({ path: `${i}.js`, content: '' })),
      ),
    ).toThrow('RESOURCE_LIMIT');
  });
  it('selects generic expression statements rather than nested eval calls', async () => {
    const content = 'foo(eval(1));';
    const [anchor] = await extractAnchors(
      [{ path, content }],
      [{ file: path, rule: 'generic', line: 1, column: 5 }],
    );
    expect(JSON.parse(anchor!.anchor)[1]).toContain('expression');
  });
  it('excludes LF and CRLF from UTF-16 column ranges', async () => {
    for (const newline of ['\n', '\r\n']) {
      const files = [{ path, content: `foo("😀"${newline});` }];
      const spec = { file: path, rule: 'generic', line: 1 };
      await expect(extractAnchors(files, [{ ...spec, column: 8 }])).resolves.toHaveLength(1);
      for (let column = 9; column < 9 + newline.length; column++) {
        await expect(extractAnchors(files, [{ ...spec, column }])).rejects.toThrow('UNANCHORABLE');
      }
    }
  }, 30_000);
  it('preserves an eval anchor when a comment moves the call', async () => {
    const before = [{ path, content: 'export const run = (x: string) => eval(x);\n' }];
    const after = [
      { path, content: '// unrelated\n\nexport const run = (x: string) => eval ( x );\n' },
    ];
    const [a] = await extractAnchors(before, [{ file: path, rule: 'security/no-eval', line: 1 }]);
    const [b] = await extractAnchors(after, [{ file: path, rule: 'security/no-eval', line: 3 }]);
    expect(a?.anchor).toBe(b?.anchor);
    expect(b?.line).toBe(3);
  }, 15_000);
  it('rejects repeated source anchors even when only one is requested', async () => {
    const files = [{ path, content: 'function f(x: string) { eval(x); eval(x); }' }];
    await expect(
      extractAnchors(files, [{ file: path, rule: 'security/no-eval', line: 1, column: 25 }]),
    ).rejects.toBeInstanceOf(FingerprintAnchorError);
  });
  it('rejects duplicate paths and oversized sources without revealing content', () => {
    expect(() =>
      validateAnchorFiles([
        { path, content: '' },
        { path, content: '' },
      ]),
    ).toThrow('INVALID_INPUT');
    expect(() => validateAnchorFiles([{ path, content: 'x'.repeat(1024 * 1024 + 1) }])).toThrow(
      'RESOURCE_LIMIT',
    );
  });
  it('preserves literals and named scopes and rejects same-line ambiguity', async () => {
    const files = [
      { path, content: 'function a() { eval("a b"); }\nfunction b() { eval("ab"); }' },
    ];
    const anchors = await extractAnchors(files, [
      { file: path, rule: 'security/no-eval', line: 1 },
      { file: path, rule: 'security/no-eval', line: 2 },
    ]);
    expect(anchors[0]?.anchor).not.toBe(anchors[1]?.anchor);
    await expect(
      extractAnchors(
        [{ path, content: 'function f() { eval(1); eval(2); }' }],
        [{ file: path, rule: 'security/no-eval', line: 1 }],
      ),
    ).rejects.toThrow('UNANCHORABLE');
  }, 15_000);
  it('ignores comment and string false positives, but detects a real eval call', async () => {
    const files = [
      { path, content: '// eval(1)\nconst s = "eval(2)";\nfunction f() { return eval(3); }' },
    ];
    const [anchor] = await extractAnchors(files, [{ file: path, rule: 'security/no-eval' }], true);
    expect(anchor?.line).toBe(3);
  });
  it('retains ASI return semantics and rejects unsupported syntax', async () => {
    const [a] = await extractAnchors(
      [{ path, content: 'function f() { return 1; }' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    const [b] = await extractAnchors(
      [{ path, content: 'function f() { return\n1; }' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    expect(a?.anchor).not.toBe(b?.anchor);
    await expect(
      extractAnchors(
        [{ path, content: 'function f() { return eval(() => 1); }' }],
        [{ file: path, rule: 'security/no-eval', line: 1 }],
      ),
    ).rejects.toThrow('UNANCHORABLE');
  }, 20_000);
  it('uses stable discriminators instead of positional ordinals for repeated anchors', async () => {
    const files = [{ path, content: 'function f(x) { eval(x); eval(x); }' }];
    const [a] = await extractAnchors(files, [
      {
        file: path,
        rule: 'security/no-eval',
        line: 1,
        column: 17,
        discriminator: 'first-condition',
      },
    ]);
    const [b] = await extractAnchors(files, [
      {
        file: path,
        rule: 'security/no-eval',
        line: 1,
        column: 26,
        discriminator: 'second-condition',
      },
    ]);
    expect(a?.anchor).toBe(b?.anchor);
    expect(a?.discriminator).not.toBe(b?.discriminator);
  }, 15_000);
  it('distinguishes array holes and optional access', async () => {
    const [a] = await extractAnchors(
      [{ path, content: 'function f() { return eval([,1]); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    const [b] = await extractAnchors(
      [{ path, content: 'function f() { return eval([1]); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    const [c] = await extractAnchors(
      [{ path, content: 'function f() { return eval(a?.b); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    const [d] = await extractAnchors(
      [{ path, content: 'function f() { return eval(a.b); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    expect(a?.anchor).not.toBe(b?.anchor);
    expect(c?.anchor).not.toBe(d?.anchor);
  }, 25_000);
  it('rejects malformed locations and source without exposing content', async () => {
    const secret = 'SENTINEL_PRIVATE_CONTENT';
    for (const files of [
      [{ path, content: 'function (' + secret }],
      [{ path, content: `function f() { eval("${secret}"); }` }],
    ]) {
      const error = await extractAnchors(files, [
        { file: path, rule: 'security/no-eval', line: 99 },
      ]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FingerprintAnchorError);
      expect(String(error)).not.toContain(secret);
      expect(String(error)).not.toContain(path);
    }
  }, 15_000);
  it('bounds concurrent worker admission and settles every admitted request', async () => {
    const files = [{ path, content: 'function f() { return eval(1); }' }];
    const pending = Array.from({ length: 5 }, () =>
      extractAnchors(files, [{ file: path, rule: 'security/no-eval', line: 1 }]),
    );
    const results = await Promise.allSettled(pending);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });
  it('distinguishes variable declaration kinds', async () => {
    const [a] = await extractAnchors(
      [{ path, content: 'const value = 1;' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    const [b] = await extractAnchors(
      [{ path, content: 'let value = 1;' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    expect(a?.anchor).not.toBe(b?.anchor);
  }, 15_000);
});
