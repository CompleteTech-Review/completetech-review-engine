import { describe, expect, it } from 'vitest';
import {
  compareMarkdownLocalizedLinkDrift,
  type LocalizedDocRecord,
} from '../src/markdown-localized-link-drift.js';

const docs = (targetPath: string, targetLocale = 'fr', extra: LocalizedDocRecord[] = []) =>
  [
    {
      documentId: 'guide-en',
      translationId: 'guide',
      path: 'docs/en/guide.md',
      locale: 'en',
      published: true,
    },
    {
      documentId: 'guide-fr',
      translationId: 'guide',
      path: 'docs/fr/guide.md',
      locale: 'fr',
      published: true,
    },
    {
      documentId: 'guide-de',
      translationId: 'guide',
      path: 'docs/de/guide-renamed.md',
      locale: 'de',
      published: true,
    },
    {
      documentId: 'topic-en',
      translationId: 'topic',
      path: 'docs/en/topic.md',
      locale: 'en',
      published: true,
    },
    {
      documentId: 'topic-target',
      translationId: 'topic',
      path: targetPath,
      locale: targetLocale,
      published: true,
    },
    ...extra,
  ] satisfies LocalizedDocRecord[];
const snapshot = (
  target: string,
  options: {
    docs?: ReturnType<typeof docs>;
    crossLanguage?: boolean;
    fallbackLocales?: string[];
    line?: number;
  } = {},
) => ({
  complete: true,
  documents: options.docs ?? docs('docs/fr/topic.md'),
  links: [
    {
      occurrenceId: 'link-1',
      sourceDocumentId: 'guide-en',
      line: options.line ?? 7,
      destination: target,
      ...(options.crossLanguage !== undefined ? { crossLanguage: options.crossLanguage } : {}),
      ...(options.fallbackLocales ? { fallbackLocales: options.fallbackLocales } : {}),
    },
  ],
});
const compare = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  compareMarkdownLocalizedLinkDrift({ before, after });

describe('Markdown localized link drift', () => {
  it('finds a changed locale despite directory moves and translated filenames', () => {
    const result = compare(
      snapshot('../fr/topic.md'),
      snapshot('../de/topic-renamed.md', {
        docs: docs('docs/de/topic-renamed.md', 'de'),
        line: 11,
      }),
    );
    expect(result.drift).toEqual([
      expect.objectContaining({
        occurrenceId: 'link-1',
        beforeLine: 7,
        afterLine: 11,
        beforeLocale: 'fr',
        afterLocale: 'de',
        preferredLocale: 'en',
        equivalentDocumentId: 'topic-en',
      }),
    ]);
  });

  it('uses explicit fallback preferences and ignores intentional cross-language links', () => {
    const fallback = compare(
      snapshot('../fr/topic.md'),
      snapshot('../de/topic-renamed.md', {
        docs: docs('docs/de/topic-renamed.md', 'de'),
        fallbackLocales: ['de', 'fr'],
      }),
    );
    expect(fallback.drift).toEqual([]);
    const declared = compare(
      snapshot('../fr/topic.md', { crossLanguage: true }),
      snapshot('../de/topic-renamed.md', {
        docs: docs('docs/de/topic-renamed.md', 'de'),
        crossLanguage: true,
      }),
    );
    expect(declared.drift).toEqual([]);
    expect(declared.unresolved).toEqual([]);
  });

  it('does not infer locale from paths or conflate equal basenames', () => {
    const records = [
      ...docs('docs/fr/topic.md'),
      {
        documentId: 'other-fr',
        translationId: 'other',
        path: 'docs/other/topic.md',
        locale: 'fr',
        published: true,
      },
    ];
    const result = compare(
      snapshot('../fr/topic.md'),
      snapshot('../de/topic-renamed.md', { docs: docs('docs/de/topic-renamed.md', 'de') }),
    );
    expect(result.drift[0]).toMatchObject({ equivalentDocumentId: 'topic-en' });
    expect(records.find((d) => d.documentId === 'other-fr')?.translationId).toBe('other');
  });

  it('keeps missing translations and ambiguous publication records unresolved', () => {
    const missing = compare(
      snapshot('../fr/topic.md'),
      snapshot('../de/topic-renamed.md', {
        docs: docs('docs/de/topic-renamed.md', 'de').filter((d) => d.documentId !== 'topic-en'),
      }),
    );
    expect(missing.unresolved).toEqual([
      expect.objectContaining({ reason: 'missing-equivalent', side: 'after' }),
    ]);
    const ambiguousDocs = [
      ...docs('docs/de/topic-renamed.md', 'de'),
      {
        documentId: 'topic-en-duplicate',
        translationId: 'topic',
        path: 'docs/en/topic-copy.md',
        locale: 'en',
        published: true,
      },
    ];
    const ambiguous = compare(
      snapshot('../fr/topic.md'),
      snapshot('../de/topic-renamed.md', { docs: ambiguousDocs }),
    );
    expect(ambiguous.unresolved).toEqual([
      expect.objectContaining({ reason: 'ambiguous-equivalent' }),
    ]);
  });

  it('preserves source identity and returns bounded static evidence', () => {
    const result = compare(
      snapshot('../fr/topic.md'),
      snapshot('../de/topic-renamed.md', {
        docs: docs('docs/de/topic-renamed.md', 'de'),
        line: 19,
      }),
    );
    expect(result).toMatchObject({
      evidenceLevel: 'static_tool',
      drift: [{ sourceDocumentId: 'guide-en', afterLine: 19, evidenceLevel: 'static_tool' }],
    });
    expect(() =>
      compareMarkdownLocalizedLinkDrift({
        before: {
          ...snapshot('../fr/topic.md'),
          links: Array(1001).fill(snapshot('../fr/topic.md').links[0]),
        },
        after: snapshot('../de/topic-renamed.md'),
      }),
    ).toThrow('invalid normalized input');
  });
});
