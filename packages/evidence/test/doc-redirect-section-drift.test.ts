import { describe, expect, it } from 'vitest';
import {
  compareMarkdownRedirectSectionDrift,
  type MarkdownSectionDriftInput,
} from '../src/doc-redirect-section-drift.js';

const file = (path: string, anchors: string[]) => ({ path, anchors });
const route = (route: string, filePath: string) => ({ route, filePath });
const redirect = (from: string, to: string) => ({ from, to });
const link = (sourcePath: string, line: number, destination: string, sourceRoute = sourcePath) => ({
  sourcePath,
  sourceRoute,
  line,
  destination,
});
const identity = (route: string, anchor: string, identity: string) => ({ route, anchor, identity });
const baseSide = (destination: string, sectionIdentities: MarkdownSectionDriftInput['before']['sectionIdentities']) => ({
  complete: true,
  files: [file('docs/source.md', []), file('docs/target.md', ['same', 'other'])],
  routes: [route('docs/source.md', 'docs/source.md'), route('docs/target.md', 'docs/target.md')],
  redirects: [],
  links: [link('docs/source.md', 3, destination)],
  sectionIdentities,
});
const input = (
  before: MarkdownSectionDriftInput['before'],
  after: MarkdownSectionDriftInput['after'],
  correspondences = [
    { before: { sourcePath: 'docs/source.md', line: 3 }, after: { sourcePath: 'docs/source.md', line: 3 } },
  ],
): MarkdownSectionDriftInput => ({ before, after, correspondences });

describe('Markdown redirect section drift', () => {
  it('finds a silently replaced heading under the same slug', () => {
    const before = baseSide('old.md#same', [identity('docs/target.md', 'same', 'installation')]);
    before.redirects.push(redirect('docs/old.md', 'target.md'));
    const after = baseSide('old.md#same', [identity('docs/target.md', 'same', 'troubleshooting')]);
    after.redirects.push(redirect('docs/old.md', 'target.md'));
    expect(compareMarkdownRedirectSectionDrift(input(before, after))).toMatchObject([
      { beforeIdentity: 'installation', afterIdentity: 'troubleshooting', beforeAnchor: 'same' },
    ]);
  });

  it('preserves identity when the destination page is renamed', () => {
    const before = baseSide('old.md#same', [identity('docs/target.md', 'same', 'installation')]);
    before.redirects.push(redirect('docs/old.md', 'target.md'));
    const after = {
      ...baseSide('old.md#same', []),
      files: [file('docs/source.md', []), file('docs/renamed.md', ['same'])],
      routes: [route('docs/source.md', 'docs/source.md'), route('docs/renamed.md', 'docs/renamed.md')],
      redirects: [redirect('docs/old.md', 'renamed.md')],
      sectionIdentities: [identity('docs/renamed.md', 'same', 'installation')],
    };
    expect(compareMarkdownRedirectSectionDrift(input(before, after))).toEqual([]);
  });

  it('uses the final explicit fragment override through multiple redirects', () => {
    const before = {
      ...baseSide('old.md#same', [identity('docs/target.md', 'other', 'new-section')]),
      redirects: [redirect('docs/old.md', 'mid.md#same'), redirect('docs/mid.md', 'target.md#other')],
    };
    const after = {
      ...baseSide('old.md#same', [identity('docs/target.md', 'other', 'old-section')]),
      redirects: [redirect('docs/old.md', 'mid.md'), redirect('docs/mid.md', 'target.md#other')],
    };
    expect(compareMarkdownRedirectSectionDrift(input(before, after))).toMatchObject([
      { beforeAnchor: 'other', afterAnchor: 'other', beforeIdentity: 'new-section' },
    ]);
  });

  it('excludes missing anchors and other unsuccessful resolver outcomes', () => {
    const before = baseSide('target.md#absent', [identity('docs/target.md', 'same', 'a')]);
    const after = baseSide('target.md#other', [identity('docs/target.md', 'other', 'b')]);
    expect(compareMarkdownRedirectSectionDrift(input(before, after))).toEqual([]);
  });

  it('ignores ambiguous section identities and is invariant to input ordering', () => {
    const before = {
      ...baseSide('target.md#same', [
        identity('docs/target.md', 'same', 'duplicate'),
        identity('docs/target.md', 'other', 'duplicate'),
        identity('docs/target.md', 'unique', 'before-unique'),
      ]),
      files: [file('docs/source.md', []), file('docs/target.md', ['same', 'other', 'unique'])],
      links: [link('docs/source.md', 3, 'target.md#same'), link('docs/source.md', 8, 'target.md#unique')],
    };
    const after = {
      ...baseSide('target.md#same', [
        identity('docs/target.md', 'same', 'different'),
        identity('docs/target.md', 'unique', 'after-unique'),
      ]),
      files: [file('docs/source.md', []), file('docs/target.md', ['same', 'other', 'unique'])],
      links: [link('docs/source.md', 3, 'target.md#same'), link('docs/source.md', 8, 'target.md#unique')],
    };
    const pairs = [
      { before: { sourcePath: 'docs/source.md', line: 3 }, after: { sourcePath: 'docs/source.md', line: 3 } },
      { before: { sourcePath: 'docs/source.md', line: 8 }, after: { sourcePath: 'docs/source.md', line: 8 } },
    ];
    const expected = compareMarkdownRedirectSectionDrift(input(before, after, pairs));
    expect(expected).toHaveLength(1);
    expect(
      compareMarkdownRedirectSectionDrift(
        input(
          { ...before, links: [...before.links].reverse(), sectionIdentities: [...before.sectionIdentities].reverse() },
          { ...after, links: [...after.links].reverse() },
          [...pairs].reverse(),
        ),
      ),
    ).toEqual(expected);
  });

  it('rejects oversized correspondence and identity inputs', () => {
    const side = baseSide('target.md#same', [identity('docs/target.md', 'same', 'stable')]);
    expect(() =>
      compareMarkdownRedirectSectionDrift(input(side, side, Array(1001).fill({ before: { sourcePath: 'docs/source.md', line: 3 }, after: { sourcePath: 'docs/source.md', line: 3 } }))),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareMarkdownRedirectSectionDrift(
        input({ ...side, sectionIdentities: Array(1001).fill(identity('docs/target.md', 'same', 'x')) }, side),
      ),
    ).toThrow('invalid normalized input');
  });
});
