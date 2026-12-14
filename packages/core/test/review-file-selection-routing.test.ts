import { describe, expect, it } from 'vitest';
import { classifyChangedAreas, isDocsOnlyChange, selectReviewFiles } from '../src/index.js';

const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

function selectFixture(files: readonly { path: string; generated?: 'set'; vendored?: 'set' }[]) {
  return selectReviewFiles({
    baseSha,
    headSha,
    attributeBaseSha: baseSha,
    files: files.map(({ path }) => ({ path })),
    attributeOutput:
      files
        .flatMap(({ path, generated = 'unspecified', vendored = 'unspecified' }) => [
          path,
          'linguist-generated',
          generated,
          path,
          'linguist-vendored',
          vendored,
        ])
        .join('\0') + '\0',
    mandatoryAgents: ['security-reviewer'],
    floorAgents: ['test-pilot'],
  });
}

describe('review file selection for routing', () => {
  it('preserves changed areas and required context when optional content is docs-only', () => {
    const docsPath = 'docs/guide.md';
    const generatedPath = 'src/api/client.generated.ts';
    const lockfilePath = 'vendor/example/pnpm-lock.yaml';
    const selection = selectFixture([
      { path: lockfilePath, vendored: 'set' },
      { path: generatedPath, generated: 'set' },
      { path: docsPath },
    ]);

    expect(selection.optionalPaths).toEqual([docsPath]);
    expect(selection.excludedFiles).toEqual([
      { path: generatedPath, reasons: ['linguist-generated'] },
      { path: lockfilePath, reasons: ['linguist-vendored'] },
    ]);
    expect(isDocsOnlyChange(selection.optionalPaths)).toBe(true);
    expect(isDocsOnlyChange(selection.routingPaths)).toBe(false);
    expect(classifyChangedAreas(selection.routingPaths).files).toEqual([
      { path: docsPath, areas: ['documentation'] },
      { path: generatedPath, areas: ['api', 'source'] },
      { path: lockfilePath, areas: ['configuration', 'dependencies'] },
    ]);
    expect(selection.lockfilePaths).toEqual([lockfilePath]);
    expect(selection.requiredAgents).toEqual(['security-reviewer', 'supply-shield', 'test-pilot']);
  });

  it('keeps unmarked dist, vendor and minified files eligible for optional review', () => {
    const paths = ['dist/client.js', 'src/preview.min.js', 'vendor/example/client.js'];
    const selection = selectFixture(paths.map((path) => ({ path })));

    expect(selection.optionalPaths).toEqual(paths);
    expect(selection.excludedFiles).toEqual([]);
  });
});
