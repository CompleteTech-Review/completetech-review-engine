import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  compareFormatJsTranslationKeyDrift,
  type FormatJsTranslationKeyDriftInput,
} from '../src/formatjs-translation-key-drift.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sourceLocation = (line = 1) => ({ file: 'messages/en.json', line });
const localeLocation = (locale: string, line = 1) => ({ file: `messages/${locale}.json`, line });

const makeInput = (): FormatJsTranslationKeyDriftInput => ({
  source: {
    locale: 'en',
    messages: [
      { id: 'welcome', defaultMessage: 'Welcome, {name}', location: sourceLocation(4) },
      { id: 'same', defaultMessage: 'Same', location: sourceLocation(8) },
    ],
  },
  translations: [
    {
      locale: 'fr',
      messages: [
        {
          id: 'welcome',
          message: 'Bienvenue, {name}',
          sourceDigest: digest('Welcome, {name}'),
          location: localeLocation('fr', 5),
        },
        {
          id: 'same',
          message: 'Même',
          sourceDigest: digest('Same'),
          location: localeLocation('fr', 9),
        },
      ],
    },
  ],
});

describe('FormatJS translation key drift comparison', () => {
  it('reports a changed default with old translation provenance and no message text', () => {
    const original = makeInput();
    const input = {
      ...original,
      source: {
        ...original.source,
        messages: [
          { id: 'welcome', defaultMessage: 'Hello, {name}', location: sourceLocation(14) },
          original.source.messages[1]!,
        ],
      },
    };
    const result = compareFormatJsTranslationKeyDrift(input);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'stale-translation',
        locale: 'fr',
        messageId: 'welcome',
        sourceLocation: sourceLocation(14),
        targetLocation: localeLocation('fr', 5),
        expectedSourceDigest: digest('Hello, {name}'),
        recordedSourceDigest: digest('Welcome, {name}'),
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('Bienvenue');
    expect(JSON.stringify(result)).not.toContain('Hello');
  });

  it('treats a refreshed provenance digest as current even when translated text is unchanged', () => {
    const original = makeInput();
    const input = {
      ...original,
      source: {
        ...original.source,
        messages: [
          { id: 'welcome', defaultMessage: 'Hello, {name}', location: sourceLocation(14) },
          original.source.messages[1]!,
        ],
      },
      translations: [
        {
          ...original.translations[0]!,
          messages: [
            { ...original.translations[0]!.messages[0]!, sourceDigest: digest('Hello, {name}') },
            original.translations[0]!.messages[1]!,
          ],
        },
      ],
    };
    expect(compareFormatJsTranslationKeyDrift(input).diagnostics).toEqual([]);
  });

  it('compares locales independently at different recorded revisions', () => {
    const original = makeInput();
    const input = {
      ...original,
      source: {
        ...original.source,
        messages: [
          { id: 'welcome', defaultMessage: 'Hello, {name}', location: sourceLocation(14) },
          original.source.messages[1]!,
        ],
      },
      translations: [
        ...original.translations,
        {
          locale: 'de',
          messages: [
            {
              id: 'welcome',
              message: 'Hallo, {name}',
              sourceDigest: digest('Hello, {name}'),
              location: localeLocation('de', 6),
            },
          ],
        },
      ],
    };
    const diagnostics = compareFormatJsTranslationKeyDrift(input).diagnostics;
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'stale-translation',
      locale: 'fr',
      messageId: 'welcome',
    });
  });

  it('does not report unchanged defaults or newly added keys as stale', () => {
    const original = makeInput();
    const input = {
      ...original,
      source: {
        ...original.source,
        messages: [
          ...original.source.messages,
          { id: 'new', defaultMessage: 'New', location: sourceLocation(20) },
        ],
      },
    };
    expect(compareFormatJsTranslationKeyDrift(input).diagnostics).toEqual([]);
  });

  it('reports duplicate IDs as ambiguous and does not guess provenance', () => {
    const original = makeInput();
    const input = {
      ...original,
      source: {
        ...original.source,
        messages: [
          ...original.source.messages,
          { id: 'welcome', defaultMessage: 'Different', location: sourceLocation(22) },
        ],
      },
    };
    expect(compareFormatJsTranslationKeyDrift(input).diagnostics).toContainEqual(
      expect.objectContaining({ code: 'ambiguous-message-id', locale: 'fr', messageId: 'welcome' }),
    );
    expect(compareFormatJsTranslationKeyDrift(input).diagnostics).not.toContainEqual(
      expect.objectContaining({ code: 'stale-translation', messageId: 'welcome' }),
    );
  });

  it('distinguishes missing and incomplete source digests', () => {
    const original = makeInput();
    const input = {
      ...original,
      translations: [
        {
          ...original.translations[0]!,
          messages: [
            {
              id: original.translations[0]!.messages[0]!.id,
              message: original.translations[0]!.messages[0]!.message,
              location: original.translations[0]!.messages[0]!.location,
            },
            {
              ...original.translations[0]!.messages[1]!,
              sourceDigestStatus: 'incomplete' as const,
            },
          ],
        },
      ],
    };
    expect(compareFormatJsTranslationKeyDrift(input).diagnostics.map(({ code }) => code)).toEqual([
      'incomplete-source-digest',
      'missing-source-digest',
    ]);
  });

  it('enforces placeholder comparator bounds', () => {
    const original = makeInput();
    const input = {
      ...original,
      source: {
        ...original.source,
        messages: [
          { ...original.source.messages[0]!, defaultMessage: 'x'.repeat(1_000_001) },
          original.source.messages[1]!,
        ],
      },
    };
    expect(() => compareFormatJsTranslationKeyDrift(input)).toThrow('resource limit');
  });
});
