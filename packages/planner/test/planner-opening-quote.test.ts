import { describe, expect, it } from 'vitest';
import { createPlanningInterviewModel } from '../src/planning-interview.js';
import { renderPlannerOpeningQuote } from '../src/planner-opening-quote.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'session-1' };
const answers = {
  'what-to-build': 'A shared garden calendar',
  'intended-users': 'Volunteers and coordinators',
  'existing-decisions': '**weekly shifts**',
};

function session(roundLimit = 2, sessionScope = scope) {
  const model = createPlanningInterviewModel();
  model.startSession(sessionScope, roundLimit);
  return model.engageSpecialist(sessionScope, {
    specialistId: 'accessibility',
    reason: 'Check keyboard access',
  });
}

describe('renderPlannerOpeningQuote', () => {
  it.each([
    [1, 1],
    [15, 1],
    [16, 2],
    [30, 2],
    [31, 3],
    [60, 3],
    [61, 4],
  ])('uses ADR 0006 duration band at %i minutes', (minutes, units) => {
    const result = renderPlannerOpeningQuote(answers, session(), minutes);
    expect(result.comment).toContain(`Planned interview: ${minutes} minutes.`);
    expect(result.reservationIntent).toMatchObject({ kind: 'reserve', units });
  });

  it('keeps duration based quote identical when round limit changes', () => {
    const a = renderPlannerOpeningQuote(answers, session(1), 30);
    const b = renderPlannerOpeningQuote(answers, session(3), 30);
    expect(a.quote).toEqual(b.quote);
    expect(a.reservationIntent.units).toBe(b.reservationIntent.units);
    expect(a.comment).toContain('**Round limit:** 1');
    expect(b.comment).toContain('**Round limit:** 3');
  });

  it('uses singular and plural quote wording and retains specialist reasons', () => {
    expect(renderPlannerOpeningQuote(answers, session(), 15).comment).toContain('1 planning unit.');
    const plural = renderPlannerOpeningQuote(answers, session(), 16).comment;
    expect(plural).toContain('2 planning units.');
    expect(plural).toContain('- accessibility: Check keyboard access');
  });

  it('escapes untrusted answers and creates a stable base intent for the exact session scope', () => {
    const current = session();
    const result = renderPlannerOpeningQuote(
      { ...answers, 'what-to-build': '[link](https://example.com) @team #42' },
      current,
      31,
    );
    expect(result.comment).toContain('&#91;link&#93;&#40;https&#58;&#47;&#47;example&#46;com&#41;');
    expect(result.reservationIntent).toEqual({
      key: JSON.stringify(['planning-units-v1', ...Object.values(scope), 'base']),
      kind: 'reserve',
      units: 3,
    });
    expect(renderPlannerOpeningQuote(answers, current, 31).reservationIntent).toEqual(
      result.reservationIntent,
    );
  });

  it('rejects reuse with a changed session scope', () => {
    const original = renderPlannerOpeningQuote(answers, session(), 30);
    const changed = renderPlannerOpeningQuote(
      answers,
      session(2, { ...scope, sessionKey: 'session-2' }),
      30,
    );
    expect(changed.reservationIntent.key).not.toBe(original.reservationIntent.key);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects malformed duration %s',
    (minutes) => expect(() => renderPlannerOpeningQuote(answers, session(), minutes)).toThrow(),
  );
});
