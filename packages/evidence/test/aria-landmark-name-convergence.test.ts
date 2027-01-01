import { describe, expect, it } from 'vitest';
import {
  ARIA_LANDMARK_NAME_CONVERGENCE_VERSION,
  evaluateAriaLandmarkNameConvergence,
  type AriaLandmarkNameConvergenceInput,
  type AriaNavigationLandmark,
} from '../src/aria-landmark-name-convergence.js';

const landmark = (
  id: string,
  name: string | null,
  purpose: string | null,
  line: number,
): AriaNavigationLandmark => ({
  page: 'account',
  treeScope: 'document',
  id,
  role: 'navigation',
  name,
  purpose,
  location: { path: 'src/account.tsx', line },
});
const run = (before: readonly AriaNavigationLandmark[], after: readonly AriaNavigationLandmark[]) =>
  evaluateAriaLandmarkNameConvergence({
    mapping: { version: 'accessfirst-aria-1', wcag: ['2.4.6'] },
    before: { complete: true, landmarks: before },
    after: { complete: true, landmarks: after },
    changedFiles: [{ path: 'src/account.tsx', lines: [{ start: 1, end: 100 }] }],
  });

describe('ARIA navigation landmark name convergence', () => {
  it('reports each newly converged pair in a three-way collision with both locations', () => {
    const before = [
      landmark('primary', 'Main', 'primary navigation', 10),
      landmark('account', 'Account', 'account navigation', 20),
      landmark('help', 'Help', 'help navigation', 30),
    ];
    const result = run(
      before,
      before.map((item) => ({ ...item, name: 'Navigation' })),
    );
    expect(result.validatorVersion).toBe(ARIA_LANDMARK_NAME_CONVERGENCE_VERSION);
    expect(result.observations.map((x) => [x.firstLandmark, x.secondLandmark])).toEqual([
      ['account', 'help'],
      ['account', 'primary'],
      ['help', 'primary'],
    ]);
    expect(result.observations[0]).toMatchObject({
      name: 'Navigation',
      firstLocation: { line: 20 },
      secondLocation: { line: 30 },
      evidenceLevel: 'static_tool',
    });
  });

  it('reports only the new pairs when an existing collision gains a newcomer', () => {
    const base = [
      landmark('one', 'Navigation', 'primary navigation', 10),
      landmark('two', 'Navigation', 'secondary navigation', 20),
      landmark('three', 'Help', 'help navigation', 30),
    ];
    const result = run(base, [base[0]!, base[1]!, { ...base[2]!, name: 'Navigation' }]);
    expect(result.observations.map((x) => [x.firstLandmark, x.secondLandmark])).toEqual([
      ['one', 'three'],
      ['three', 'two'],
    ]);
  });

  it('ignores swapped names when the pair does not converge', () => {
    const a = landmark('a', 'Primary', 'primary navigation', 10);
    const b = landmark('b', 'Secondary', 'secondary navigation', 20);
    expect(
      run(
        [a, b],
        [
          { ...a, name: 'Secondary' },
          { ...b, name: 'Primary' },
        ],
      ).observations,
    ).toEqual([]);
  });

  it('keeps repeated identical navigation and separate pages out of findings', () => {
    const a = landmark('a', 'Main', 'primary navigation', 10);
    const b = landmark('b', 'Footer', 'secondary navigation', 20);
    const c = { ...landmark('a', 'Main', 'primary navigation', 30), page: 'checkout' };
    const d = { ...landmark('b', 'Footer', 'secondary navigation', 40), page: 'checkout' };
    const result = run(
      [a, b, c, d],
      [
        { ...a, name: 'Navigation' },
        { ...b, name: 'Navigation' },
        { ...c, name: 'Navigation' },
        { ...d, name: 'Footer' },
      ],
    );
    expect(result.observations.map((x) => x.page)).toEqual(['account']);
  });

  it('counts unresolved purposes as inconclusive and does not equate missing names', () => {
    const a = landmark('a', null, 'primary navigation', 10);
    const b = landmark('b', null, null, 20);
    const result = run(
      [a, b],
      [
        { ...a, name: 'Navigation' },
        { ...b, name: 'Navigation' },
      ],
    );
    expect(result.observations).toEqual([]);
    expect(result.inconclusive).toBe(1);
  });

  it('does not report a repaired translation', () => {
    const a = landmark('a', 'Primary', 'primary navigation', 10);
    const b = landmark('b', 'Secondary', 'secondary navigation', 20);
    expect(
      run(
        [a, b],
        [
          { ...a, name: 'Navigation' },
          { ...b, name: 'Secondary navigation' },
        ],
      ).observations,
    ).toEqual([]);
  });

  it('validates bounded normalized input and rejects duplicate stable identities', () => {
    const item = landmark('a', 'Main', 'primary navigation', 10);
    const input: AriaLandmarkNameConvergenceInput = {
      mapping: { version: 'v1', wcag: [] },
      before: { complete: true, landmarks: [item, item] },
      after: { complete: true, landmarks: [] },
      changedFiles: [],
    };
    expect(() => evaluateAriaLandmarkNameConvergence(input)).toThrow('invalid normalized input');
    expect(() => run([item], [{ ...item, location: { path: '../escape', line: 1 } }])).toThrow(
      'invalid normalized input',
    );
  });
});
