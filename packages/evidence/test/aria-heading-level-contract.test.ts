import { describe, expect, it } from 'vitest';
import {
  evaluateAriaHeadingLevelContract,
  type AriaHeadingLevelContractInput,
} from '../src/aria-heading-level-contract.js';

const mapping = {
  version: 'accessfirst-aria-2',
  roles: [{ role: 'heading', requiresExplicitLevel: true, wcag: ['1.3.1'] }],
};
const element = (
  path: string,
  role = 'heading',
  ariaLevel?: string,
  attributesComplete = true,
  nativeLevel?: number,
) => ({
  role,
  ...(ariaLevel === undefined ? {} : { ariaLevel }),
  ...(nativeLevel === undefined ? {} : { nativeLevel }),
  location: { path, line: 4, column: 2 },
  attributesComplete,
});
const run = (
  elements: ReturnType<typeof element>[],
  rules: AriaHeadingLevelContractInput['mapping'] = mapping,
) => evaluateAriaHeadingLevelContract({ mapping: rules, elements });

describe('ARIA heading level contract', () => {
  it('accepts positive integer levels beyond six and preserves mapping and location evidence', () => {
    expect(run([element('src/page.tsx', 'heading', '12')])).toMatchObject({
      status: 'complete',
      mappingVersion: 'accessfirst-aria-2',
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('distinguishes a missing level from present empty, zero, fractional and noncanonical values', () => {
    expect(
      run([
        element('src/missing.tsx'),
        element('src/empty.tsx', 'heading', ''),
        element('src/zero.tsx', 'heading', '0'),
        element('src/fraction.tsx', 'heading', '2.5'),
        element('src/leading-zero.tsx', 'heading', '02'),
      ]),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'invalid_aria_level', value: '', location: { path: 'src/empty.tsx' } },
        { code: 'invalid_aria_level', value: '2.5', location: { path: 'src/fraction.tsx' } },
        { code: 'invalid_aria_level', value: '02', location: { path: 'src/leading-zero.tsx' } },
        { code: 'missing_aria_level', location: { path: 'src/missing.tsx' }, wcag: ['1.3.1'] },
        { code: 'invalid_aria_level', value: '0', location: { path: 'src/zero.tsx' } },
      ],
    });
  });

  it('uses an independently established native level and does not inspect non-heading roles', () => {
    expect(
      run([
        element('src/native.tsx', 'heading', undefined, true, 3),
        element('src/button.tsx', 'button', 'bad'),
      ]),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('marks missing data incomplete and does not call it a clean result', () => {
    expect(run([element('src/partial.tsx', 'heading', undefined, false)])).toMatchObject({
      status: 'incomplete',
      incompleteElements: 1,
      diagnostics: [],
    });
  });

  it('keeps duplicate observations and sorts findings deterministically', () => {
    const repeated = element('src/z.tsx', 'heading', 'bad');
    const result = run([repeated, element('src/a.tsx'), repeated]);
    expect(result.diagnostics.map(({ code, location }) => [code, location.path])).toEqual([
      ['missing_aria_level', 'src/a.tsx'],
      ['invalid_aria_level', 'src/z.tsx'],
      ['invalid_aria_level', 'src/z.tsx'],
    ]);
  });

  it('rejects malformed normalized inputs and duplicate mapping roles', () => {
    expect(() => run([element('../escape.tsx')])).toThrow('invalid normalized input');
    expect(() => run([element('src/bad.tsx', 'heading', undefined, true, 0)])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([], { version: 'v1', roles: [mapping.roles[0]!, mapping.roles[0]!] })).toThrow(
      'invalid normalized input',
    );
  });
});
