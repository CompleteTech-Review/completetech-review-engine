import { describe, expect, it } from 'vitest';
import { createPlanningInterviewModel } from '../src/planning-interview.js';
import { renderSessionOpeningComment } from '../src/session-opening-comment.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'session-1' };
const answers = {
  'what-to-build': 'A shared garden calendar',
  'intended-users': 'Volunteers and coordinators',
  'existing-decisions': 'Weekly shifts; no reminders',
};

const activeReferencePattern = /@[a-z0-9][a-z0-9_.-]*|#\d+|\bGH-\d+/i;

// Single-pass HTML entity decoding mirrors CommonMark paragraph text decoding.
function decodeEntities(markdown: string): string {
  return markdown.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|commat|num));/gi,
    (match, dec?: string, hex?: string, named?: string) => {
      if (dec !== undefined) return String.fromCodePoint(Number.parseInt(dec, 10));
      if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
      switch (named?.toLowerCase()) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'commat':
          return '@';
        case 'num':
          return '#';
        default:
          return match;
      }
    },
  );
}

function session() {
  const model = createPlanningInterviewModel();
  model.startSession(scope, 3);
  model.engageSpecialist(scope, { specialistId: 'accessibility', reason: 'Check keyboard access' });
  return model.engageSpecialist(scope, { specialistId: 'security', reason: 'Protect member data' });
}

describe('renderSessionOpeningComment', () => {
  it('keeps session keys and specialist IDs distinct through UTF-8 encoding', () => {
    const variants = [
      ['ops\ud800', 'ops\\ud800'],
      ['ops\ud801', 'ops\\ud801'],
      ['ops\udc00', 'ops\\udc00'],
      ['ops\ufffd', 'ops\ufffd'],
      ['ops\\ud800', 'ops\\\\ud800'],
      ['ops\ud83d\ude00', 'ops😀'],
    ] as const;
    const model = createPlanningInterviewModel();
    for (const [sessionKey, expected] of variants) {
      const current = { ...scope, sessionKey };
      let session = model.startSession(current, 1);
      for (const [specialistId] of variants) {
        session = model.engageSpecialist(current, { specialistId, reason: 'Review' });
      }
      const markdown = Buffer.from(renderSessionOpeningComment(answers, session)).toString('utf8');
      const lines = decodeEntities(markdown).split('\n');
      expect(lines).toContain('**Session key:** ' + expected);
      expect(lines.filter((line) => line.startsWith('- '))).toEqual(
        variants.map(([, label]) => '- ' + label + ': Review'),
      );
    }
  });

  it('keeps canonically equivalent identifiers distinct after NFC normalization', () => {
    const model = createPlanningInterviewModel();
    const started = model.startSession({ ...scope, sessionKey: 'cafe\u0301' }, 2);
    model.engageSpecialist(
      { ...scope, sessionKey: 'cafe\u0301' },
      { specialistId: 'café', reason: 'First' },
    );
    const engaged = model.engageSpecialist(
      { ...scope, sessionKey: 'cafe\u0301' },
      { specialistId: 'cafe\u0301', reason: 'Second' },
    );
    const decoded = decodeEntities(renderSessionOpeningComment(answers, engaged)).normalize('NFC');
    expect(started.sessionKey).toBe('cafe\u0301');
    expect(decoded).toContain('**Session key:** \\u0063\\u0061\\u0066\\u0065\\u0301');
    expect(decoded).toContain('- café: First');
    expect(decoded).toContain('- \\u0063\\u0061\\u0066\\u0065\\u0301: Second');
  });

  it('breaks commit references in round limits without losing the number', () => {
    const model = createPlanningInterviewModel();
    const decoded = decodeEntities(
      renderSessionOpeningComment(answers, model.startSession(scope, 3647118)),
    );
    expect(decoded).not.toMatch(/\b[0-9a-f]{7,40}\b/i);
    expect(decoded.replace(/\u200B/g, '')).toContain('**Round limit:** 3647118');
  });

  it('breaks every part of long hexadecimal references after decoding', () => {
    for (const sha of ['abcdef152fe04', 'abcdef0123456789abcdef0123456789abcdef01']) {
      const decoded = decodeEntities(
        renderSessionOpeningComment({ 'what-to-build': sha }, session()),
      );
      expect(decoded).not.toMatch(/\b[0-9a-f]{7,40}\b/i);
      expect(decoded.replace(/\u200B/g, '')).toContain(sha);
    }
  });

  it('distinguishes default-ignorable identifier characters and rejects invisible IDs', () => {
    const model = createPlanningInterviewModel();
    model.startSession(scope, 1);
    model.engageSpecialist(scope, { specialistId: 'ops', reason: 'First' });
    const engaged = model.engageSpecialist(scope, { specialistId: 'ops\u034f', reason: 'Second' });
    const decoded = decodeEntities(renderSessionOpeningComment(answers, engaged));
    expect(decoded).toContain('- ops: First');
    expect(decoded).toContain('- ops\\u034f: Second');
    expect(() =>
      renderSessionOpeningComment(answers, { ...engaged, sessionKey: '\u034f' }),
    ).toThrow();
    expect(() =>
      renderSessionOpeningComment(answers, {
        ...engaged,
        engagements: [{ specialistId: '\u034f', reason: 'x' }],
      }),
    ).toThrow();
  });

  it('visibly escapes bidirectional controls in answers and specialist reasons', () => {
    const text = 'Retain for \u202e12\u202c days';
    const decoded = decodeEntities(
      renderSessionOpeningComment(
        {
          ...answers,
          'existing-decisions': text,
          'intended-users': '\u061c\u200f\u2066Staff\u2069',
        },
        { ...session(), engagements: [{ specialistId: 'ops', reason: text }] },
      ),
    );
    expect(decoded).not.toMatch(/\p{Bidi_Control}/u);
    expect(decoded).toContain('**Already decided:** Retain for \\u202e12\\u202c days');
    expect(decoded).toContain('- ops: Retain for \\u202e12\\u202c days');
    expect(decoded).toContain('**Intended users:** \\u061c\\u200f\\u2066Staff\\u2069');
  });

  it('treats invisible-only prose as blank, including across the truncation boundary', () => {
    const output = renderSessionOpeningComment(
      {
        'what-to-build': '\u200B\u034f\u202e',
        'intended-users': '\u200B'.repeat(2000) + 'visible',
        'existing-decisions': ' '.repeat(2000) + '\u200B\u034f\u202e',
      },
      session(),
    );
    expect(output).toContain('**What to build:** Not provided.');
    expect(output).toContain('**Intended users:** … [truncated]');
    expect(output).toContain('**Already decided:** Not provided.');
    expect(() =>
      renderSessionOpeningComment(answers, {
        ...session(),
        engagements: [{ specialistId: 'ops', reason: '\u200B\u034f\u202e' }],
      }),
    ).toThrow();
  });

  it('renders the structured scope and actual engagements deterministically', () => {
    const input = session();
    const before = structuredClone(input);
    const output = renderSessionOpeningComment(answers, input);
    expect(output).toBe(
      '## Planning session started\n\n' +
        '**Session key:** session&#45;1\n' +
        '**Round limit:** 3\n\n' +
        '**What to build:** A shared garden calendar\n\n' +
        '**Intended users:** Volunteers and coordinators\n\n' +
        '**Already decided:** Weekly shifts&#59; no reminders\n\n' +
        '**Engaged specialists:**\n' +
        '- accessibility: Check keyboard access\n' +
        '- security: Protect member data',
    );
    expect(renderSessionOpeningComment(answers, input)).toBe(output);
    expect(input).toEqual(before);
  });

  it('reports no engagements without inventing any', () => {
    const model = createPlanningInterviewModel();
    expect(renderSessionOpeningComment(answers, model.startSession(scope, 1))).toContain(
      '**Engaged specialists:**\nNone yet.',
    );
  });

  it('marks absent, blank and non-string answers as not provided', () => {
    const output = renderSessionOpeningComment(
      { 'what-to-build': '  ', 'intended-users': 42, 'existing-decisions': null },
      session(),
    );
    expect(output.match(/Not provided\./g)).toHaveLength(3);
    expect(renderSessionOpeningComment(null, session()).match(/Not provided\./g)).toHaveLength(3);
    expect(renderSessionOpeningComment([], session()).match(/Not provided\./g)).toHaveLength(3);
  });

  it('renders untrusted Markdown, HTML, links and mentions as inert text on one line', () => {
    const hostile =
      '@team @org/team #841 owner/repo#9 GH-321 c742728 &#64;team &commat;team **bold** [link](https://example.com) <img src=x> &amp;\n# heading\n- item `code`';
    const model = createPlanningInterviewModel();
    const hostileScope = { ...scope, sessionKey: '@all/#841/GH-12' };
    model.startSession(hostileScope, 1);
    const engaged = model.engageSpecialist(hostileScope, {
      specialistId: '@org/team',
      reason: '<b>reason</b>\n@person #841 GH-45',
    });
    const output = renderSessionOpeningComment({ ...answers, 'what-to-build': hostile }, engaged);
    expect(output).toContain(
      '&#64;\u200Bteam &#64;\u200Borg&#47;team &#35;\u200B841 owner&#47;repo&#35;\u200B9 GH&#45;\u200B321 c74272\u200B8 &#38;&#35;\u200B64&#59;team &#38;commat&#59;team &#42;&#42;bold&#42;&#42; &#91;link&#93;&#40;https&#58;&#47;&#47;example&#46;com&#41; &#60;img src&#61;x&#62; &#38;amp&#59; &#35; heading',
    );
    expect(output).toContain('&#64;\u200Ball&#47;&#35;\u200B841&#47;GH&#45;\u200B12');
    expect(output).toContain(
      '&#64;\u200Borg&#47;team: &#60;b&#62;reason&#60;&#47;b&#62; &#64;\u200Bperson &#35;\u200B841 GH&#45;\u200B45',
    );
    expect(output).not.toContain('@');
    expect(output).not.toContain('<img');

    const decoded = decodeEntities(output);
    expect(activeReferencePattern.test(decoded)).toBe(false);
    expect(decoded).not.toMatch(/\b[0-9a-f]{7,40}\b/i);
    expect(decoded).toContain('@\u200Bteam');
    expect(decoded).toContain('@\u200Borg/team');
    expect(decoded).toContain('#\u200B841');
    expect(decoded).toContain('GH-\u200B321');
    expect(decoded).toContain('@\u200Ball/#\u200B841/GH-\u200B12');
    expect(decoded).toContain('@\u200Bperson #\u200B841 GH-\u200B45');
  });

  it('preserves distinct session keys and specialist IDs that differ only by whitespace or escapes', () => {
    const variants = ['plan A', 'plan  A', ' plan A', 'plan\tA', 'plan\nA', 'plan\\u0020A'];
    const renderedKeys = variants.map((sessionKey) => {
      const model = createPlanningInterviewModel();
      const started = model.startSession({ ...scope, sessionKey }, 1);
      const output = renderSessionOpeningComment(answers, started);
      const line = decodeEntities(output)
        .split('\n')
        .find((entry) => entry.startsWith('**Session key:** '));
      expect(line).toBeDefined();
      return line!;
    });
    expect(new Set(renderedKeys).size).toBe(variants.length);
    expect(renderedKeys[0]).toBe('**Session key:** plan\\u0020A');
    expect(renderedKeys[1]).toBe('**Session key:** plan\\u0020\\u0020A');
    expect(renderedKeys[5]).toBe('**Session key:** plan\\\\u0020A');

    const model = createPlanningInterviewModel();
    model.startSession(scope, 2);
    model.engageSpecialist(scope, { specialistId: 'plan A', reason: 'First specialist' });
    model.engageSpecialist(scope, { specialistId: 'plan  A', reason: 'Second specialist' });
    model.engageSpecialist(scope, { specialistId: 'plan\\u0020A', reason: 'Third specialist' });
    model.engageSpecialist(scope, { specialistId: '@org/team', reason: 'Fourth specialist' });
    const engaged = model.engageSpecialist(scope, {
      specialistId: '@\u200Borg/team',
      reason: 'Fifth specialist',
    });
    const output = renderSessionOpeningComment(answers, engaged);
    const decoded = decodeEntities(output);
    expect(activeReferencePattern.test(decoded)).toBe(false);
    expect(decoded).toContain('- plan\\u0020A: First specialist');
    expect(decoded).toContain('- plan\\u0020\\u0020A: Second specialist');
    expect(decoded).toContain('- plan\\\\u0020A: Third specialist');
    expect(decoded).toContain('- @\u200Borg/team: Fourth specialist');
    expect(decoded).toContain('- @\\u200borg/team: Fifth specialist');
  });

  it('bounds oversized form answers and marks truncation', () => {
    const output = renderSessionOpeningComment(
      { ...answers, 'what-to-build': 'x'.repeat(100_000) },
      session(),
    );
    expect(output).toContain('x'.repeat(2000) + '… [truncated]');
    expect(output.length).toBeLessThan(3000);

    const spacePrefixed = renderSessionOpeningComment(
      { ...answers, 'existing-decisions': ' '.repeat(2000) + 'No external storage' },
      session(),
    );
    expect(spacePrefixed).toContain('**Already decided:** … [truncated]');
    expect(spacePrefixed).not.toContain('**Already decided:** Not provided.');

    const surrogateAtBoundary = renderSessionOpeningComment(
      {
        ...answers,
        'what-to-build': 'a'.repeat(1999) + '😀',
        'existing-decisions': ' '.repeat(1999) + '😀',
      },
      session(),
    );
    expect(surrogateAtBoundary).toContain(
      '**What to build:** ' + 'a'.repeat(1999) + '… [truncated]',
    );
    expect(surrogateAtBoundary).toContain('**Already decided:** … [truncated]');
    expect(/[\uD800-\uDFFF]/.test(surrogateAtBoundary)).toBe(false);

    const controlPrefixed = renderSessionOpeningComment(
      { ...answers, 'existing-decisions': '\n\t\u0000'.repeat(1000) + 'No external storage' },
      session(),
    );
    expect(controlPrefixed).toContain('**Already decided:** … [truncated]');

    const allSpacesLong = renderSessionOpeningComment(
      { ...answers, 'existing-decisions': ' '.repeat(5000) },
      session(),
    );
    expect(allSpacesLong).toContain('**Already decided:** Not provided.');
  });

  it('rejects invalid session data instead of inventing session facts', () => {
    const valid = session();
    for (const invalid of [
      { ...valid, sessionKey: '' },
      { ...valid, sessionKey: '\u0000' },
      { ...valid, sessionKey: '\u200B' },
      { ...valid, sessionKey: 'x'.repeat(513) },
      { ...valid, roundLimit: 0 },
      { ...valid, engagements: [{ specialistId: 'x', reason: '' }] },
      { ...valid, engagements: [{ specialistId: '\u0000', reason: 'y' }] },
      {
        ...valid,
        engagements: Array.from({ length: 51 }, () => ({ specialistId: 'x', reason: 'y' })),
      },
    ]) {
      expect(() => renderSessionOpeningComment(answers, invalid)).toThrow();
    }
  });
});
