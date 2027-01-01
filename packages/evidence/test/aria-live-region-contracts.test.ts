import { describe, expect, it } from 'vitest';
import {
  evaluateAriaLiveRegionContracts,
  type AriaLiveRegionContractInput,
} from '../src/aria-live-region-contracts.js';

const mapping = {
  version: 'accessfirst-live-1',
  roles: [
    { role: 'status', defaultLive: 'polite' as const, rule: 'aria-live-status', wcag: ['4.1.3'] },
    { role: 'alert', defaultLive: 'assertive' as const, rule: 'aria-live-alert', wcag: ['4.1.3'] },
    { role: 'group', defaultLive: 'off' as const, rule: 'aria-live-region', wcag: ['4.1.3'] },
  ],
};
const observation = (
  id: string,
  role: string,
  mode: 'off' | 'polite' | 'assertive' | 'unknown',
  source: 'inherited' | 'explicit' | 'unknown',
  path: string,
  attributesComplete = true,
) => ({
  id,
  role,
  effective: { mode, source },
  attributesComplete,
  location: { path, line: 8, column: 4 },
});
const input = (
  before: ReturnType<typeof observation>[],
  after: ReturnType<typeof observation>[],
  version = mapping.version,
): AriaLiveRegionContractInput => ({
  mapping,
  before: { mappingVersion: version, elements: before },
  after: { mappingVersion: version, elements: after },
});

describe('ARIA live region contracts', () => {
  it('reports retained active regions becoming explicitly off with mapping and source location', () => {
    expect(
      evaluateAriaLiveRegionContracts(
        input(
          [observation('notice', 'status', 'polite', 'inherited', 'src/page.tsx')],
          [observation('notice', 'status', 'off', 'explicit', 'src/page.tsx')],
        ),
      ),
    ).toMatchObject({
      status: 'complete',
      mappingVersion: 'accessfirst-live-1',
      diagnostics: [
        {
          code: 'live_announcement_silenced',
          elementId: 'notice',
          role: 'status',
          rule: 'aria-live-status',
          from: 'polite',
          to: 'off',
          toSource: 'explicit',
          location: { path: 'src/page.tsx', line: 8, column: 4 },
          wcag: ['4.1.3'],
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
  });

  it('does not report removal when the equivalent role default remains active', () => {
    expect(
      evaluateAriaLiveRegionContracts(
        input(
          [observation('notice', 'status', 'polite', 'explicit', 'src/page.tsx')],
          [observation('notice', 'status', 'polite', 'inherited', 'src/page.tsx')],
        ),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('does not call a move between active modes silence', () => {
    expect(
      evaluateAriaLiveRegionContracts(
        input(
          [observation('notice', 'status', 'polite', 'explicit', 'src/page.tsx')],
          [observation('notice', 'status', 'assertive', 'explicit', 'src/page.tsx')],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('uses supplied effective values for nested scopes and leaves uncertain inputs unknown', () => {
    const result = evaluateAriaLiveRegionContracts(
      input(
        [
          observation('outer', 'status', 'polite', 'explicit', 'src/page.tsx'),
          observation('inner', 'group', 'polite', 'inherited', 'src/page.tsx'),
          observation('implicit', 'mystery', 'polite', 'inherited', 'src/page.tsx'),
        ],
        [
          observation('outer', 'status', 'polite', 'explicit', 'src/page.tsx'),
          observation('inner', 'group', 'off', 'explicit', 'src/page.tsx'),
          observation('implicit', 'mystery', 'off', 'explicit', 'src/page.tsx'),
        ],
      ),
    );
    expect(result).toMatchObject({ status: 'incomplete', incompleteElements: 1 });
    expect(result.diagnostics.map(({ elementId }) => elementId)).toEqual(['inner']);
  });

  it('marks mapping version mismatches incomplete without comparing observations', () => {
    const data = input(
      [observation('notice', 'status', 'polite', 'explicit', 'src/page.tsx')],
      [observation('notice', 'status', 'off', 'explicit', 'src/page.tsx')],
      'accessfirst-live-old',
    );
    expect(evaluateAriaLiveRegionContracts(data)).toMatchObject({
      status: 'incomplete',
      incompleteElements: 2,
      diagnostics: [],
      mappingVersion: 'accessfirst-live-1',
    });
  });

  it('matches stable identities independent of observation order and sorts findings', () => {
    const result = evaluateAriaLiveRegionContracts(
      input(
        [
          observation('z', 'status', 'polite', 'explicit', 'src/z.tsx'),
          observation('a', 'alert', 'assertive', 'explicit', 'src/a.tsx'),
        ],
        [
          observation('a', 'alert', 'off', 'explicit', 'src/a.tsx'),
          observation('z', 'status', 'off', 'explicit', 'src/z.tsx'),
        ],
      ),
    );
    expect(result.diagnostics.map(({ elementId }) => elementId)).toEqual(['a', 'z']);
  });

  it('keeps incomplete effective attributes and unknown modes from producing conclusions', () => {
    const result = evaluateAriaLiveRegionContracts(
      input(
        [observation('partial', 'status', 'polite', 'explicit', 'src/page.tsx')],
        [observation('partial', 'status', 'off', 'unknown', 'src/page.tsx', false)],
      ),
    );
    expect(result).toMatchObject({ status: 'incomplete', incompleteElements: 1, diagnostics: [] });
  });
});
