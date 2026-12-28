import { describe, expect, it } from 'vitest';
import { validateInternalDocLinks } from '../src/internal-doc-links.js';

const files = [
  { path: 'docs/start.md', anchors: ['intro', 'intro-1'] },
  { path: 'docs/guide/next steps.md', anchors: ['setup'] },
  { path: 'README.md' },
];
const link = (destination: string, sourcePath = 'docs/start.md') => ({
  sourcePath,
  line: 7,
  destination,
});
const run = (destinations: string[]) =>
  validateInternalDocLinks({ files, links: destinations.map((destination) => link(destination)) });

describe('internal documentation links', () => {
  it('resolves nested paths, encoded spaces, parents, queries and same-document anchors', () => {
    expect(
      run([
        'guide/next%20steps.md?view=1#setup',
        './guide/../start.md#intro-1',
        '#intro',
        '?view=1#intro',
        '../README.md',
        'guide/next%20steps.md#setup?literal',
      ]).diagnostics,
    ).toEqual([{ code: 'missing-anchor', linkIndex: 5 }]);
  });
  it('distinguishes absent files, anchors and unavailable inventories', () => {
    expect(run(['missing.md#x', '#missing', '../README.md#x']).diagnostics).toEqual([
      { code: 'missing-file', linkIndex: 0 },
      { code: 'missing-anchor', linkIndex: 1 },
      { code: 'unknown-anchors', linkIndex: 2 },
    ]);
  });
  it('matches exact supplied anchors including duplicate heading suffixes', () => {
    expect(run(['#intro', '#intro-1', '#intro-2', '#%69ntro']).diagnostics).toEqual([
      { code: 'missing-anchor', linkIndex: 2 },
    ]);
  });
  it('ignores external destinations and rejects escapes and malformed destinations', () => {
    expect(
      run([
        'https://example.test/a',
        '//example.test/a',
        'mailto:test@example.test',
        '../../outside.md',
        '%2e%2e/%2e%2e/outside',
        '/root.md',
        '%ZZ',
        'bad%00.md',
      ]).diagnostics,
    ).toEqual([3, 4, 5, 6, 7].map((linkIndex) => ({ code: 'invalid-destination', linkIndex })));
  });
  it('rejects final dot segments while allowing them inside file paths', () => {
    expect(
      run([
        '.',
        '..',
        'start.md/.',
        'start.md/%2e',
        'guide/..',
        'guide/%2e%2e',
        './start.md',
        'guide/../start.md',
      ]).diagnostics,
    ).toEqual([0, 1, 2, 3, 4, 5].map((linkIndex) => ({ code: 'invalid-destination', linkIndex })));
  });
  it('applies the path length limit after resolution against the source directory', () => {
    const path = `${'a'.repeat(170)}/${'b'.repeat(170)}/${'c'.repeat(165)}`;
    const result = validateInternalDocLinks({
      files: [...files, { path: `docs/${path}` }],
      links: [link(path), link(`${path}d`), link(`${path.slice(0, -1)}d`)],
    });
    expect(result.diagnostics).toEqual([
      { code: 'invalid-destination', linkIndex: 1 },
      { code: 'missing-file', linkIndex: 2 },
    ]);
  });
  it('rejects malformed or oversized input without echoing data', () => {
    for (const input of [
      { files, links: [link('x', '../secret')] },
      { files: [...files, files[0]], links: [] },
      { files, links: [link('x'.repeat(2049))] },
      { files, links: Array(1001).fill(link('x')) },
      { files: [{ path: 'docs/start.md', anchors: Array(1001).fill('x') }], links: [] },
      { files, links: [link('x', 'missing.md')] },
      { files, links: new Array(1) },
    ]) {
      expect(() => validateInternalDocLinks(input as never)).toThrow('invalid normalized input');
    }
  });
  it('is deterministic, does not mutate inputs and does not copy untrusted fields', () => {
    const input = { files, links: [{ ...link('missing.md'), provenance: 'private' }] };
    const before = structuredClone(input);
    const result = validateInternalDocLinks(input);
    expect(result).toEqual(validateInternalDocLinks(input));
    expect(input).toEqual(before);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(result).toMatchObject({ evidenceLevel: 'static_tool' });
  });
});
