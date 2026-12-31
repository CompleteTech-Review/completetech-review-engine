import { describe, expect, it } from 'vitest';
import { compareReleaseExportPatternCoverage } from '../src/release-export-pattern-coverage.js';

const pkg = (overrides: Record<string, unknown> = {}) => ({
  packageName: 'example',
  inventoryComplete: true,
  subpathExamples: [],
  mappings: [],
  packedFiles: [],
  ...overrides,
});
const mapping = (subpath: string, condition: string, targetPath: string | null) => ({
  subpath,
  condition,
  targetPath,
});
const compare = (base: unknown, head: unknown) =>
  compareReleaseExportPatternCoverage({ base, head } as never);

describe('release export pattern coverage', () => {
  it('resolves nested single-star captures and unchanged equivalent patterns', () => {
    const example = './features/a/deep/tool';
    const source = pkg({
      subpathExamples: [example],
      mappings: [mapping('./features/*', 'import', './dist/features/*.js')],
      packedFiles: ['dist/features/a/deep/tool.js'],
    });
    expect(compare(source, structuredClone(source)).diagnostics).toEqual([]);
  });

  it('substitutes every target star with the same capture', () => {
    const example = './features/a/deep/tool';
    const source = pkg({
      subpathExamples: [example],
      mappings: [mapping('./features/*', 'import', './dist/*/feature-*.js')],
      packedFiles: ['dist/a/deep/tool/feature-a/deep/tool.js'],
    });
    expect(compare(source, structuredClone(source)).diagnostics).toEqual([]);
  });

  it('treats replacement tokens in captures as literal text', () => {
    const example = './features/$&';
    const source = pkg({
      subpathExamples: [example],
      mappings: [mapping('./features/*', 'import', './dist/*.js')],
      packedFiles: ['dist/$&.js'],
    });
    expect(compare(source, structuredClone(source)).diagnostics).toEqual([]);
  });

  it('applies exact overrides and reports resolved head targets absent from the inventory', () => {
    const example = './features/special';
    const base = pkg({
      subpathExamples: [example],
      mappings: [mapping('./features/*', 'import', './old/*.js')],
      packedFiles: ['old/special.js'],
    });
    const head = pkg({
      subpathExamples: [example],
      mappings: [
        mapping('./features/*', 'import', './dist/*.js'),
        mapping(example, 'import', './dist/special.js'),
      ],
      packedFiles: [],
    });
    expect(compare(base, head).diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: example,
        condition: 'import',
        targetPath: 'dist/special.js',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a more specific null exclusion as lost exposure', () => {
    const example = './features/private';
    const base = pkg({
      subpathExamples: [example],
      mappings: [mapping('./features/*', 'import', './dist/*.js')],
      packedFiles: ['dist/private.js'],
    });
    const head = pkg({
      subpathExamples: [example],
      mappings: [
        mapping('./features/*', 'import', './dist/*.js'),
        mapping(example, 'import', null),
      ],
      packedFiles: ['dist/private.js'],
    });
    expect(compare(base, head).diagnostics).toEqual([
      {
        code: 'lost-exposure',
        packageName: 'example',
        subpath: example,
        condition: 'import',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks unsupported ambiguous inputs inconclusive and rejects multi-star patterns', () => {
    const ex = './x/a';
    const base = pkg({
      subpathExamples: [ex],
      mappings: [mapping('./x/*', 'import', './a/*.js'), mapping('./*/a', 'import', './b/*.js')],
      packedFiles: ['a/a.js'],
    });
    const result = compare(base, base);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.some((d) => d.code === 'unsupported-pattern')).toBe(true);
    expect(() => compare(pkg({ mappings: [mapping('./*/*', 'import', './*.js')] }), pkg())).toThrow(
      'invalid normalized input',
    );
  });

  it('bounds candidate work', () => {
    const examples = Array.from({ length: 100 }, (_, i) => `./x${i}`);
    const mappings = Array.from({ length: 60 }, (_, i) => mapping(`./x${i}`, `c${i}`, './x.js'));
    const result = compare(
      pkg({ subpathExamples: examples, mappings }),
      pkg({ subpathExamples: examples, mappings }),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toContain('resource-limit');
  });
});
