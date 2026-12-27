import { describe, expect, it } from 'vitest';
import { createPlanningInterviewModel } from '../src/planning-interview.js';
import { renderSessionOpeningComment } from '../src/session-opening-comment.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'session-1' };
const answers = {
  'what-to-build': 'A shared garden calendar',
  'intended-users': 'Volunteers and coordinators',
  'existing-decisions': 'Weekly shifts; no reminders',
};

function session() {
  const model = createPlanningInterviewModel();
  model.startSession(scope, 3);
  model.engageSpecialist(scope, { specialistId: 'accessibility', reason: 'Check keyboard access' });
  return model.engageSpecialist(scope, { specialistId: 'security', reason: 'Protect member data' });
}

describe('renderSessionOpeningComment', () => {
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
      '@team **bold** [link](https://example.com) <img src=x> &amp;\n# heading\n- item `code`';
    const model = createPlanningInterviewModel();
    model.startSession({ ...scope, sessionKey: '@all' }, 1);
    const engaged = model.engageSpecialist(
      { ...scope, sessionKey: '@all' },
      {
        specialistId: '@org/team',
        reason: '<b>reason</b>\n@person',
      },
    );
    const output = renderSessionOpeningComment({ ...answers, 'what-to-build': hostile }, engaged);
    expect(output).toContain(
      '&#64;team &#42;&#42;bold&#42;&#42; &#91;link&#93;&#40;https&#58;&#47;&#47;example&#46;com&#41; &#60;img src&#61;x&#62; &#38;amp&#59; &#35; heading',
    );
    expect(output).toContain('&#64;all');
    expect(output).toContain('&#64;org&#47;team: &#60;b&#62;reason&#60;&#47;b&#62; &#64;person');
    expect(output).not.toContain('@');
    expect(output).not.toContain('<img');
  });

  it('bounds oversized form answers and marks truncation', () => {
    const output = renderSessionOpeningComment(
      { ...answers, 'what-to-build': 'x'.repeat(100_000) },
      session(),
    );
    expect(output).toContain('x'.repeat(2000) + '… [truncated]');
    expect(output.length).toBeLessThan(3000);
  });

  it('rejects invalid session data instead of inventing session facts', () => {
    const valid = session();
    for (const invalid of [
      { ...valid, sessionKey: '' },
      { ...valid, sessionKey: 'x'.repeat(513) },
      { ...valid, roundLimit: 0 },
      { ...valid, engagements: [{ specialistId: 'x', reason: '' }] },
      {
        ...valid,
        engagements: Array.from({ length: 51 }, () => ({ specialistId: 'x', reason: 'y' })),
      },
    ]) {
      expect(() => renderSessionOpeningComment(answers, invalid)).toThrow();
    }
  });
});
