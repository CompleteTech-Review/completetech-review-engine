import { describe, expect, it } from 'vitest';
import {
  ARIA_TOGGLE_STATE_LOSS_RULE,
  ARIA_TOGGLE_STATE_LOSS_VERSION,
  evaluateAriaToggleStateLoss,
  type AriaToggleStateObservation,
  type AriaToggleStateSnapshot,
} from '../src/aria-toggle-state-loss.js';

const observation = (
  overrides: Partial<AriaToggleStateObservation> = {},
): AriaToggleStateObservation => ({
  documentId: 'doc',
  treeScopeId: 'root',
  elementId: 'toggle',
  role: 'button',
  pressed: 'true',
  attributesComplete: true,
  location: { path: 'src/view.tsx', line: 10 },
  ...overrides,
});
const snapshot = (
  snapshotId: string,
  observations: readonly AriaToggleStateObservation[],
  complete = true,
): AriaToggleStateSnapshot => ({ snapshotId, observations, complete });
const mapping = {
  version: 'map-v1',
  rules: [
    {
      tool: 'static-review',
      toolVersion: '1.2.0',
      rule: ARIA_TOGGLE_STATE_LOSS_RULE,
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
function compare(
  before: readonly AriaToggleStateObservation[],
  after: readonly AriaToggleStateObservation[],
  currentComplete = true,
) {
  return evaluateAriaToggleStateLoss({
    baseline: snapshot('base', before),
    current: snapshot('head', after, currentComplete),
    mappings: mapping,
    tool: 'static-review',
    toolVersion: '1.2.0',
    changedFiles: [{ path: 'src/view.tsx', lines: [{ start: 10, end: 12 }] }],
  });
}

describe('static retained button toggle-state loss', () => {
  it('reports removal of an explicit pressed state and maps its changed line', () => {
    const result = compare(
      [observation()],
      [observation({ pressed: 'undefined', location: { path: 'src/view.tsx', line: 12 } })],
    );
    expect(result.validatorVersion).toBe(ARIA_TOGGLE_STATE_LOSS_VERSION);
    expect(result.findings).toMatchObject([
      {
        before: 'true',
        after: 'undefined',
        mapping: 'mapped',
        wcag: ['4.1.2'],
        changeMatch: 'changed_line',
      },
    ]);
  });

  it('treats transitions among true, false and mixed as state changes, not loss', () => {
    const before = [
      observation(),
      observation({ elementId: 'off', pressed: 'false' }),
      observation({ elementId: 'mixed', pressed: 'mixed' }),
    ];
    const after = [
      observation({ pressed: 'false' }),
      observation({ elementId: 'off', pressed: 'mixed' }),
      observation({ elementId: 'mixed', pressed: 'true' }),
    ];
    const result = compare(before, after);
    expect(result.findings).toEqual([]);
    expect(result.stateTransitions).toBe(3);
  });

  it('matches a moved element by stable identity and keeps identical IDs in separate roots distinct', () => {
    const before = [observation(), observation({ treeScopeId: 'shadow-root', pressed: 'false' })];
    const after = [
      observation({ pressed: 'undefined', location: { path: 'src/moved.tsx', line: 25 } }),
      observation({ treeScopeId: 'shadow-root', pressed: 'false' }),
    ];
    const result = compare(before, after);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      treeScopeId: 'root',
      currentLocation: { path: 'src/moved.tsx', line: 25 },
      changeMatch: 'unchanged_file',
    });
    expect(result.retained).toBe(1);
  });

  it('does not infer loss from incomplete observations and ignores an unchanged sibling', () => {
    const result = compare(
      [observation(), observation({ elementId: 'sibling', pressed: 'mixed' })],
      [
        observation({ pressed: 'undefined', attributesComplete: false }),
        observation({ elementId: 'sibling', pressed: 'mixed' }),
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toBe(1);
    expect(result.retained).toBe(1);
  });

  it('does not report dynamic values or role changes as toggle-state loss', () => {
    const result = compare(
      [observation(), observation({ elementId: 'role' })],
      [
        observation({ pressed: 'dynamic' }),
        observation({ elementId: 'role', role: 'switch', pressed: 'undefined' }),
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toBe(1);
    expect(result.roleChanged).toBe(1);
  });
});
