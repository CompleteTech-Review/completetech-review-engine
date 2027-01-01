import { describe, expect, it } from 'vitest';
import {
  DOC_LINK_CASE_MISMATCHES_VERSION,
  findDocLinkCaseMismatches,
} from '../src/doc-link-case-mismatches.js';

const files = [
  { path: 'docs/start.md', anchors: ['intro', 'intro-1'] },
  { path: 'docs/guide/Next Steps.md', anchors: ['setup'] },
  { path: 'docs/nested/sub/API Guide.md', anchors: ['endpoints'] },
  { path: 'docs/Notes.md' },
  { path: 'docs/Case.md', anchors: ['one'] },
  { path: 'docs/case.md', anchors: ['two'] },
  { path: 'docs/CafÉ.md', anchors: ['menu'] },
];

const link = (destination: string, sourcePath = 'docs/start.md', line = 7) => ({
  sourcePath,
  line,
  destination,
});

describe('documentation link case mismatches', () => {
  it('distinguishes a case-only mismatch on nested paths and encoded spaces', () => {
    const result = findDocLinkCaseMismatches({
      files,
      links: [
        link('nested/sub/api%20guide.md#endpoints', 'docs/start.md', 12),
        link('guide/next%20steps.md?view=1#setup', 'docs/start.md', 15),
        link('../../GUIDE/next%20steps.md', 'docs/nested/sub/API Guide.md', 21),
      ],
    });

    expect(result).toEqual({
      validatorVersion: DOC_LINK_CASE_MISMATCHES_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'case-mismatch',
          linkIndex: 0,
          sourcePath: 'docs/start.md',
          line: 12,
          resolvedPath: 'docs/nested/sub/api guide.md',
          suggestedPath: 'docs/nested/sub/API Guide.md',
          fragment: 'endpoints',
          fragmentStatus: 'valid',
        },
        {
          code: 'case-mismatch',
          linkIndex: 1,
          sourcePath: 'docs/start.md',
          line: 15,
          resolvedPath: 'docs/guide/next steps.md',
          suggestedPath: 'docs/guide/Next Steps.md',
          fragment: 'setup',
          fragmentStatus: 'valid',
        },
        {
          code: 'case-mismatch',
          linkIndex: 2,
          sourcePath: 'docs/nested/sub/API Guide.md',
          line: 21,
          resolvedPath: 'docs/GUIDE/next steps.md',
          suggestedPath: 'docs/guide/Next Steps.md',
        },
      ],
    });
  });

  it('reports missing and unavailable anchors against the corrected file', () => {
    const result = findDocLinkCaseMismatches({
      files,
      links: [
        link('guide/next%20steps.md#missing-section', 'docs/start.md', 4),
        link('notes.md#heading', 'docs/start.md', 9),
        link('notes.md#heading%20two', 'docs/start.md', 10),
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'case-mismatch',
        linkIndex: 0,
        sourcePath: 'docs/start.md',
        line: 4,
        resolvedPath: 'docs/guide/next steps.md',
        suggestedPath: 'docs/guide/Next Steps.md',
        fragment: 'missing-section',
        fragmentStatus: 'missing-anchor',
      },
      {
        code: 'case-mismatch',
        linkIndex: 1,
        sourcePath: 'docs/start.md',
        line: 9,
        resolvedPath: 'docs/notes.md',
        suggestedPath: 'docs/Notes.md',
        fragment: 'heading',
        fragmentStatus: 'unknown-anchors',
      },
      {
        code: 'case-mismatch',
        linkIndex: 2,
        sourcePath: 'docs/start.md',
        line: 10,
        resolvedPath: 'docs/notes.md',
        suggestedPath: 'docs/Notes.md',
        fragment: 'heading two',
        fragmentStatus: 'unknown-anchors',
      },
    ]);
  });

  it('refuses to suggest a path when two case-colliding candidates exist', () => {
    const result = findDocLinkCaseMismatches({
      files,
      links: [link('CASE.md#one', 'docs/start.md', 18)],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-case-match',
        linkIndex: 0,
        sourcePath: 'docs/start.md',
        line: 18,
        resolvedPath: 'docs/CASE.md',
        fragment: 'one',
      },
    ]);
    expect(result.diagnostics[0]).not.toHaveProperty('suggestedPath');
  });

  it('keeps genuinely absent files as missing-file and folds only ASCII characters', () => {
    const result = findDocLinkCaseMismatches({
      files,
      links: [link('absent.md#x', 'docs/start.md', 3), link('café.md#menu', 'docs/start.md', 5)],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'missing-file',
        linkIndex: 0,
        sourcePath: 'docs/start.md',
        line: 3,
        resolvedPath: 'docs/absent.md',
        fragment: 'x',
      },
      {
        code: 'missing-file',
        linkIndex: 1,
        sourcePath: 'docs/start.md',
        line: 5,
        resolvedPath: 'docs/café.md',
        fragment: 'menu',
      },
    ]);
  });

  it('ignores exact matches and external links', () => {
    const result = findDocLinkCaseMismatches({
      files,
      links: [
        link('guide/Next%20Steps.md#setup'),
        link('nested/sub/API%20Guide.md#endpoints'),
        link('#intro-1'),
        link('https://example.test/docs/GUIDE.md'),
        link('//example.test/docs/GUIDE.md'),
        link('mailto:docs@example.test'),
      ],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('preserves non-missing-file diagnostics and internal-doc-links path limits', () => {
    const longPath = `${'a'.repeat(170)}/${'b'.repeat(170)}/${'c'.repeat(165)}`;
    const result = findDocLinkCaseMismatches({
      files: [...files, { path: `docs/${longPath}` }],
      links: [
        link('guide/Next%20Steps.md#missing', 'docs/start.md', 2),
        link('notes.md#any', 'docs/start.md', 3),
        link('Notes.md#any', 'docs/start.md', 4),
        link(`${longPath}d`, 'docs/start.md', 5),
        link('../../outside.md', 'docs/start.md', 6),
      ],
    });

    expect(result.diagnostics).toEqual([
      { code: 'missing-anchor', linkIndex: 0, sourcePath: 'docs/start.md', line: 2 },
      {
        code: 'case-mismatch',
        linkIndex: 1,
        sourcePath: 'docs/start.md',
        line: 3,
        resolvedPath: 'docs/notes.md',
        suggestedPath: 'docs/Notes.md',
        fragment: 'any',
        fragmentStatus: 'unknown-anchors',
      },
      { code: 'unknown-anchors', linkIndex: 2, sourcePath: 'docs/start.md', line: 4 },
      { code: 'invalid-destination', linkIndex: 3, sourcePath: 'docs/start.md', line: 5 },
      { code: 'invalid-destination', linkIndex: 4, sourcePath: 'docs/start.md', line: 6 },
    ]);
  });

  it('rejects malformed input and does not mutate or copy untrusted fields', () => {
    expect(() =>
      findDocLinkCaseMismatches({
        files,
        links: [link('missing.md', 'docs/unknown.md')],
      }),
    ).toThrow('invalid normalized input');

    const input = {
      files: [...files],
      links: [{ ...link('notes.md#a'), provenance: 'private-secret' }],
    };
    const snapshot = structuredClone(input);
    const result = findDocLinkCaseMismatches(input);

    expect(input).toEqual(snapshot);
    expect(result).toEqual(findDocLinkCaseMismatches(input));
    expect(JSON.stringify(result)).not.toContain('private-secret');
  });
});
