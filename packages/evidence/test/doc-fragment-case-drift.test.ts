import { describe, expect, it } from 'vitest';
import { compareDocFragmentCaseDrift } from '../src/doc-fragment-case-drift.js';

const snapshot = (
  files: { path: string; anchors?: string[] }[],
  links: { id: string; sourcePath: string; line: number; destination: string }[],
) => ({
  files: [
    ...files,
    ...[...new Set(links.map((link) => link.sourcePath))]
      .filter((sourcePath) => !files.some((file) => file.path === sourcePath))
      .map((path) => ({ path })),
  ],
  links: links.map(({ id, ...link }) => ({ ...link, occurrenceId: id })),
});

describe('documentation fragment case drift', () => {
  it('suggests a unique ASCII case-only renderer ID change without rewriting the link', () => {
    const result = compareDocFragmentCaseDrift({
      base: snapshot(
        [{ path: 'docs/guide.md', anchors: ['Install-CLI'] }],
        [
          {
            id: 'install',
            sourcePath: 'docs/index.md',
            line: 4,
            destination: 'guide.md#Install-CLI',
          },
        ],
      ),
      head: snapshot(
        [{ path: 'docs/guide.md', anchors: ['install-cli'] }],
        [
          {
            id: 'install',
            sourcePath: 'docs/index.md',
            line: 12,
            destination: 'guide.md#Install-CLI',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'suggested-match',
        occurrenceId: 'install',
        sourcePath: 'docs/index.md',
        line: 12,
        targetPath: 'docs/guide.md',
        requestedFragment: 'Install-CLI',
        candidateId: 'install-cli',
      },
    ]);
  });

  it('resolves identical fragments independently on each exact document target', () => {
    const result = compareDocFragmentCaseDrift({
      base: snapshot(
        [
          { path: 'docs/a.md', anchors: ['Topic'] },
          { path: 'docs/b.md', anchors: ['Topic'] },
        ],
        [
          { id: 'a', sourcePath: 'docs/index.md', line: 2, destination: 'a.md#Topic' },
          { id: 'b', sourcePath: 'docs/index.md', line: 3, destination: 'b.md#Topic' },
        ],
      ),
      head: snapshot(
        [
          { path: 'docs/a.md', anchors: ['topic'] },
          { path: 'docs/b.md', anchors: ['Topic'] },
        ],
        [
          { id: 'a', sourcePath: 'docs/index.md', line: 2, destination: 'a.md#Topic' },
          { id: 'b', sourcePath: 'docs/index.md', line: 3, destination: 'b.md#Topic' },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ occurrenceId: 'a', targetPath: 'docs/a.md', candidateId: 'topic' }),
    ]);
  });

  it('does not suggest a near match when the exact fragment remains valid', () => {
    const result = compareDocFragmentCaseDrift({
      base: snapshot(
        [{ path: 'docs/guide.md', anchors: ['Topic'] }],
        [{ id: 'topic', sourcePath: 'docs/index.md', line: 5, destination: 'guide.md#Topic' }],
      ),
      head: snapshot(
        [{ path: 'docs/guide.md', anchors: ['Topic', 'topic'] }],
        [{ id: 'topic', sourcePath: 'docs/index.md', line: 6, destination: 'guide.md#Topic' }],
      ),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('reports multiple case-only candidates as ambiguous', () => {
    const result = compareDocFragmentCaseDrift({
      base: snapshot(
        [{ path: 'docs/guide.md', anchors: ['Install'] }],
        [{ id: 'install', sourcePath: 'docs/index.md', line: 4, destination: 'guide.md#Install' }],
      ),
      head: snapshot(
        [{ path: 'docs/guide.md', anchors: ['install', 'INSTALL'] }],
        [{ id: 'install', sourcePath: 'docs/index.md', line: 9, destination: 'guide.md#Install' }],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'ambiguous',
        occurrenceId: 'install',
        sourcePath: 'docs/index.md',
        line: 9,
        targetPath: 'docs/guide.md',
        requestedFragment: 'Install',
        candidateIds: ['INSTALL', 'install'],
      },
    ]);
  });

  it('marks missing anchor inventories inconclusive and omits unrelated absent targets', () => {
    const result = compareDocFragmentCaseDrift({
      base: snapshot(
        [{ path: 'docs/guide.md', anchors: ['Topic'] }],
        [
          {
            id: 'unavailable',
            sourcePath: 'docs/index.md',
            line: 4,
            destination: 'guide.md#Topic',
          },
          { id: 'other', sourcePath: 'docs/index.md', line: 5, destination: 'other.md#Topic' },
        ],
      ),
      head: snapshot(
        [{ path: 'docs/guide.md' }],
        [
          {
            id: 'unavailable',
            sourcePath: 'docs/index.md',
            line: 7,
            destination: 'guide.md#Topic',
          },
          { id: 'other', sourcePath: 'docs/index.md', line: 8, destination: 'other.md#Topic' },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'inconclusive',
        occurrenceId: 'unavailable',
        sourcePath: 'docs/index.md',
        line: 7,
        targetPath: 'docs/guide.md',
        requestedFragment: 'Topic',
      },
    ]);
  });
});
