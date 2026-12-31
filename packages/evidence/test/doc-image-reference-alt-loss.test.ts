import { describe, expect, it } from 'vitest';
import {
  detectDocImageReferenceAltLoss,
  type DocImageReferenceOccurrence,
} from '../src/doc-image-reference-alt-loss.js';

const occurrence = (
  id: string,
  overrides: Partial<DocImageReferenceOccurrence> = {},
): DocImageReferenceOccurrence => ({
  id,
  sourcePath: 'docs/guide/page.md',
  line: 8,
  column: 3,
  altText: 'A chart',
  target: { status: 'resolved', destination: '../images/chart.svg' },
  decorative: false,
  ...overrides,
});

const compare = (before: DocImageReferenceOccurrence[], after: DocImageReferenceOccurrence[]) =>
  detectDocImageReferenceAltLoss({ before, after, provenanceVerified: true });

describe('documentation image reference alt loss', () => {
  it('reports alt text becoming empty or whitespace only with head coordinates', () => {
    expect(
      compare(
        [occurrence('image-1')],
        [occurrence('image-1', { altText: '   ', line: 19, column: 7 })],
      ).diagnostics,
    ).toEqual([
      {
        code: 'nonempty-alt-lost',
        occurrenceId: 'image-1',
        sourcePath: 'docs/guide/page.md',
        line: 19,
        column: 7,
      },
    ]);
  });

  it('does not report whitespace-only edits that leave nonempty text', () => {
    expect(
      compare([occurrence('image-1')], [occurrence('image-1', { altText: '  A chart  ' })])
        .diagnostics,
    ).toEqual([]);
  });

  it('tracks separate uses of one asset by stable occurrence ID', () => {
    expect(
      compare(
        [occurrence('first'), occurrence('second', { line: 20 })],
        [occurrence('first', { altText: '' }), occurrence('second', { line: 21 })],
      ).diagnostics.map(({ occurrenceId }) => occurrenceId),
    ).toEqual(['first']);
  });

  it('accepts a moved reference definition when its resolved target is unchanged', () => {
    expect(
      compare(
        [
          occurrence('ref-use', {
            target: { status: 'resolved', destination: '../images/chart.svg' },
          }),
        ],
        [
          occurrence('ref-use', {
            sourcePath: 'docs/guide/sections/page.md',
            altText: '',
            target: { status: 'resolved', destination: '../../images/chart.svg' },
          }),
        ],
      ).diagnostics,
    ).toHaveLength(1);
  });

  it('ignores replaced targets, ambiguous labels, and unavailable partial parses', () => {
    expect(
      compare(
        [occurrence('replaced'), occurrence('ambiguous'), occurrence('partial')],
        [
          occurrence('replaced', {
            altText: '',
            target: { status: 'resolved', destination: '../images/other.svg' },
          }),
          occurrence('ambiguous', { altText: '', target: { status: 'ambiguous' } }),
          occurrence('partial', { altText: null }),
        ],
      ).diagnostics,
    ).toEqual([]);
  });

  it('skips known decorative images and distinguishes empty from unavailable labels', () => {
    expect(
      compare(
        [occurrence('decorative', { decorative: true }), occurrence('empty', { altText: '' })],
        [occurrence('decorative', { altText: '' }), occurrence('empty', { altText: ' ' })],
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not claim static_tool evidence without verified provenance', () => {
    expect(
      detectDocImageReferenceAltLoss({
        before: [occurrence('image-1')],
        after: [occurrence('image-1', { altText: '' })],
        provenanceVerified: false,
      }).evidenceLevel,
    ).toBe('unverified');
  });

  it('rejects duplicate IDs and oversized decoded input', () => {
    expect(() => compare([occurrence('same'), occurrence('same')], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(Array(1001).fill(occurrence('same')), [])).toThrow(
      'invalid normalized input',
    );
  });
});
