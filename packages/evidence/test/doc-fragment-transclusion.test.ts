import { describe, expect, it } from 'vitest';
import { validateDocFragmentTransclusion } from '../src/doc-fragment-transclusion.js';

const files = [
  { path: 'docs/guide/host.md', anchors: ['intro', 'shared'] },
  { path: 'docs/other/host.md', anchors: ['intro'] },
  { path: 'docs/guide/details.md', anchors: ['part'] },
  { path: 'docs/shared.md' },
];
const fragment = {
  path: 'snippets/shared.md',
  links: [
    { line: 4, destination: 'details.md#part' },
    { line: 9, destination: '#shared' },
  ],
};
const run = (overrides: Record<string, unknown> = {}) =>
  validateDocFragmentTransclusion({
    files,
    hosts: [{ path: 'docs/guide/host.md' }, { path: 'docs/other/host.md' }],
    inclusions: [
      { hostPath: 'docs/guide/host.md', fragmentPath: fragment.path, siteId: 'guide-intro' },
      { hostPath: 'docs/other/host.md', fragmentPath: fragment.path, siteId: 'other-intro' },
    ],
    fragments: [fragment],
    hostsComplete: true,
    ...overrides,
  } as never);

describe('documentation fragment transclusion', () => {
  it('resolves local links in each rendered host directory and identifies host-specific breaks', () => {
    expect(run().diagnostics).toEqual([
      {
        code: 'missing-file',
        linkIndex: 2,
        fragmentPath: fragment.path,
        line: 4,
        hostPath: 'docs/other/host.md',
        siteId: 'other-intro',
      },
      {
        code: 'missing-anchor',
        linkIndex: 3,
        fragmentPath: fragment.path,
        line: 9,
        hostPath: 'docs/other/host.md',
        siteId: 'other-intro',
      },
    ]);
  });

  it('checks fragment-only links against final host anchors and distinguishes unknown inventories', () => {
    const anchorFragment = { path: fragment.path, links: [{ line: 9, destination: '#intro' }] };
    const result = validateDocFragmentTransclusion({
      files: [files[0]!, { path: files[1]!.path }, ...files.slice(2)],
      hosts: [{ path: files[0]!.path }, { path: files[1]!.path }],
      inclusions: [{ hostPath: files[1]!.path, fragmentPath: fragment.path, siteId: 'repeat-a' }],
      fragments: [anchorFragment],
      hostsComplete: true,
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-anchors',
        linkIndex: 0,
        fragmentPath: fragment.path,
        line: 9,
        hostPath: files[1]!.path,
        siteId: 'repeat-a',
      },
    ]);
  });

  it('preserves repeated inclusion sites and reports incomplete host coverage', () => {
    const input = {
      files,
      hosts: [{ path: 'docs/guide/host.md' }],
      inclusions: [
        { hostPath: 'docs/guide/host.md', fragmentPath: fragment.path, siteId: 'repeat-a' },
        { hostPath: 'docs/guide/host.md', fragmentPath: fragment.path, siteId: 'repeat-b' },
      ],
      fragments: [fragment],
      hostsComplete: false,
    };
    const result = validateDocFragmentTransclusion(input);
    expect(result.coverage).toBe('incomplete');
    expect(result.diagnostics).toEqual([]);
    expect(result.expandedLinkCount).toBe(4);
  });

  it('rejects expansion above the bound before checking links', () => {
    const links = Array.from({ length: 501 }, (_, index) => ({
      line: index + 1,
      destination: '#missing',
    }));
    expect(() =>
      validateDocFragmentTransclusion({
        files: [{ path: 'docs/host.md', anchors: [] }],
        hosts: [{ path: 'docs/host.md' }],
        inclusions: [
          { hostPath: 'docs/host.md', fragmentPath: 'snippets/a.md', siteId: 'a' },
          { hostPath: 'docs/host.md', fragmentPath: 'snippets/a.md', siteId: 'b' },
        ],
        fragments: [{ path: 'snippets/a.md', links }],
        hostsComplete: true,
      }),
    ).toThrow('invalid normalized input');
  });
});
