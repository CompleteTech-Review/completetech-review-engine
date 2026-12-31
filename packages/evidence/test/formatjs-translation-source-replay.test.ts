import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compareFormatJsTranslationSourceReplay } from '../src/formatjs-translation-source-replay.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';
import type { FormatJsTranslationSourceReplayInput } from '../src/formatjs-translation-source-replay.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sourceLoc = (line = 1) => ({ file: 'src/messages.ts', line, column: 2 });
const targetLoc = (line = 1) => ({ file: 'locales/fr.json', line, column: 2 });
const observation = (
  id: string,
  location: FormatJsMessageObservation['location'],
  args: FormatJsMessageObservation['arguments'] = [],
): FormatJsMessageObservation => ({ id, location, status: 'parsed', arguments: args });

const input = (): FormatJsTranslationSourceReplayInput => ({
  source: {
    locale: 'en',
    messages: [{ id: 'greeting', defaultMessage: 'Hello {name}', location: sourceLoc() }],
  },
  targets: [
    {
      locale: 'fr',
      messages: [
        {
          id: 'greeting',
          message: 'Bonjour {name}',
          sourceDigest: digest('Hello {name}'),
          location: targetLoc(),
        },
      ],
      observations: [observation('greeting', targetLoc(), [{ name: 'name', kind: 'argument' }])],
      complete: true,
    },
  ],
  sourceObservations: [observation('greeting', sourceLoc(), [{ name: 'name', kind: 'argument' }])],
  sourceComplete: true,
});

describe('FormatJS translation source replay', () => {
  it('reports a changed default with unchanged arguments as stale while preserving parity', () => {
    const value = input();
    const changed = {
      ...value,
      source: {
        ...value.source,
        messages: [{ ...value.source.messages[0]!, defaultMessage: 'Welcome {name}' }],
      },
    };
    const result = compareFormatJsTranslationSourceReplay(changed);
    expect(result.locales[0]?.pairs).toEqual([
      expect.objectContaining({
        locale: 'fr',
        messageId: 'greeting',
        sourceRevision: 'stale',
        placeholderParity: 'compatible',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('Bonjour');
    expect(JSON.stringify(result)).not.toContain('Welcome');
  });

  it('keeps missing arguments on an old translation and does not report it current', () => {
    const value = input();
    const changed = {
      ...value,
      source: {
        ...value.source,
        messages: [{ ...value.source.messages[0]!, defaultMessage: 'Welcome {name} {count}' }],
      },
      sourceObservations: [
        observation('greeting', sourceLoc(), [
          { name: 'name', kind: 'argument' },
          { name: 'count', kind: 'number' },
        ]),
      ],
    };
    const result = compareFormatJsTranslationSourceReplay(changed);
    expect(result.locales[0]?.keyDrift.diagnostics[0]?.code).toBe('stale-translation');
    expect(result.locales[0]?.placeholderParity.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'missing-argument', argument: 'count' }),
    );
    expect(result.locales[0]?.pairs[0]).toMatchObject({
      sourceRevision: 'stale',
      placeholderParity: 'incompatible',
    });
  });

  it('marks a current translation structurally incompatible when placeholders differ', () => {
    const value = input();
    const changed = {
      ...value,
      targets: [
        {
          ...value.targets[0]!,
          observations: [
            observation('greeting', targetLoc(), [{ name: 'other', kind: 'argument' }]),
          ],
        },
      ],
    };
    const result = compareFormatJsTranslationSourceReplay(changed);
    expect(result.locales[0]?.pairs[0]).toMatchObject({
      sourceRevision: 'current',
      placeholderParity: 'incompatible',
    });
  });

  it('binds identical IDs to their target locale independently', () => {
    const value = input();
    const deLocation = { file: 'locales/de.json', line: 3 };
    const changed = {
      ...value,
      targets: [
        value.targets[0]!,
        {
          locale: 'de',
          messages: [
            {
              id: 'greeting',
              message: 'Hallo {name}',
              sourceDigest: digest('old'),
              location: deLocation,
            },
          ],
          observations: [observation('greeting', deLocation, [{ name: 'name', kind: 'argument' }])],
          complete: true,
        },
      ],
    };
    const result = compareFormatJsTranslationSourceReplay(changed);
    expect(
      result.locales
        .flatMap(({ pairs }) => pairs)
        .map(({ locale, sourceRevision }) => [locale, sourceRevision]),
    ).toEqual([
      ['de', 'stale'],
      ['fr', 'current'],
    ]);
  });

  it('surfaces partial parser and inventory coverage as unavailable evidence', () => {
    const value = input();
    const changed = {
      ...value,
      sourceComplete: false,
      targets: [
        {
          ...value.targets[0]!,
          observations: [
            {
              id: 'greeting',
              location: targetLoc(),
              status: 'unavailable' as const,
              reason: 'parser-not-run',
            },
          ],
        },
      ],
    };
    const result = compareFormatJsTranslationSourceReplay(changed);
    expect(result.locales[0]?.pairs[0]).toMatchObject({ evidence: 'unavailable' });
    expect(result.locales[0]?.placeholderParity.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'syntax-unavailable', reason: 'parser-not-run' }),
    );
  });
});
