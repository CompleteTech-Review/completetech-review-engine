import { describe, expect, it } from 'vitest';
import {
  analyzeLocaleBidiPlaceholderCoverage,
  type LocaleBidiPlaceholderMessage,
  type LocaleBidiPlaceholderSegment,
} from '../src/locale-bidi-placeholder-coverage.js';

const location = { file: 'locales/ar.json', line: 12, column: 4 };
const text = (value: string): LocaleBidiPlaceholderSegment => ({ kind: 'text', value });
const interpolation = (occurrenceId: string): LocaleBidiPlaceholderSegment => ({
  kind: 'interpolation',
  occurrenceId,
});
const msg = (
  segments: LocaleBidiPlaceholderSegment[],
  key = 'greeting',
): LocaleBidiPlaceholderMessage => ({ key, location, status: 'parsed', segments });
const revision = (messages: LocaleBidiPlaceholderMessage[], complete = true) => ({
  messages,
  complete,
});

describe('locale bidi placeholder coverage', () => {
  it('detects an occurrence moved out of a balanced isolate onto literal text', () => {
    const result = analyzeLocaleBidiPlaceholderCoverage({
      before: revision([msg([text('\u2068'), interpolation('name'), text('\u2069')])]),
      after: revision([msg([text('\u2068literal\u2069 '), interpolation('name')])]),
    });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'isolation-context-changed',
        occurrenceId: 'name',
        beforeIsolates: ['FSI'],
        afterIsolates: [],
        beforeLocation: location,
        afterLocation: location,
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('literal');
  });

  it('tracks nested isolate kinds and leaves an unchanged occurrence alone', () => {
    const unchanged = msg([
      text('\u2067prefix \u2068'),
      interpolation('name'),
      text('\u2069\u2069'),
    ]);
    const changed = msg([text('\u2067prefix '), interpolation('name'), text('\u2069')]);
    const result = analyzeLocaleBidiPlaceholderCoverage({
      before: revision([unchanged]),
      after: revision([changed]),
    });
    expect(result.diagnostics).toMatchObject([
      { beforeIsolates: ['RLI', 'FSI'], afterIsolates: ['RLI'] },
    ]);
    expect(
      analyzeLocaleBidiPlaceholderCoverage({
        before: revision([unchanged]),
        after: revision([unchanged]),
      }).diagnostics,
    ).toEqual([]);
  });

  it('pairs repeated placeholder IDs by exact branch path', () => {
    const choices = (reverse: boolean): LocaleBidiPlaceholderMessage =>
      msg(
        [
          {
            kind: 'choice',
            complete: true,
            branches: reverse
              ? [
                  {
                    selector: 'other',
                    segments: [text('\u2068'), interpolation('item'), text('\u2069')],
                  },
                  { selector: 'one', segments: [interpolation('item')] },
                ]
              : [
                  { selector: 'one', segments: [interpolation('item')] },
                  {
                    selector: 'other',
                    segments: [text('\u2068'), interpolation('item'), text('\u2069')],
                  },
                ],
          },
        ],
        'count',
      );
    expect(
      analyzeLocaleBidiPlaceholderCoverage({
        before: revision([choices(false)]),
        after: revision([choices(true)]),
      }).diagnostics,
    ).toEqual([]);
  });

  it('marks incomplete branches and inventories uncertain without inventing a pairing', () => {
    const partial = msg(
      [
        {
          kind: 'choice',
          complete: false,
          branches: [{ selector: 'known', segments: [interpolation('x')] }],
        },
      ],
      'count',
    );
    const result = analyzeLocaleBidiPlaceholderCoverage({
      before: revision([partial], false),
      after: revision([msg([], 'count')]),
    });
    expect(result.status).toBe('uncertain');
    expect(result.uncertainty).toContain('incomplete-inventory');
    expect(result.uncertainty).toContain('incomplete-branches');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports malformed isolate controls and rejects embedding controls', () => {
    const result = analyzeLocaleBidiPlaceholderCoverage({
      before: revision([msg([text('\u2069'), interpolation('x')])]),
      after: revision([msg([interpolation('x')])]),
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'unmatched-pdi', side: 'before', messageKey: 'greeting' }),
    ]);
    expect(() =>
      analyzeLocaleBidiPlaceholderCoverage({
        before: revision([msg([text('\u202A'), interpolation('x')])]),
        after: revision([msg([interpolation('x')])]),
      }),
    ).toThrow('invalid control sequence');
  });
});
