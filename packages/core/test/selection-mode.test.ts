import { describe, expect, it } from 'vitest';
import { authorizeSelection, SELECTION_MODES, type SelectionMode } from '../src/selection-mode.js';

describe('selection mode authorization', () => {
  it.each(SELECTION_MODES)('requires an explicit grant in %s', (mode) => {
    expect(authorizeSelection({ mode, action: 'choose_model', grants: {} })).toBe(false);
    expect(
      authorizeSelection({ mode, action: 'choose_model', grants: { [mode]: ['choose_model'] } }),
    ).toBe(mode !== 'locked');
    const other = SELECTION_MODES.find((item) => item !== mode)!;
    expect(
      authorizeSelection({ mode, action: 'choose_model', grants: { [other]: ['choose_model'] } }),
    ).toBe(false);
  });

  it.each([
    'choose_preset',
    'choose_model',
    'customize_agent',
    'build_workflow',
    'advanced_configuration',
  ])('checks the exact grant for %s', (action) => {
    expect(authorizeSelection({ mode: 'advanced', action, grants: { advanced: [action] } })).toBe(
      true,
    );
    expect(authorizeSelection({ mode: 'advanced', action, grants: { advanced: [] } })).toBe(false);
  });

  it('never delegates sensitive administration through selection grants', () => {
    for (const mode of SELECTION_MODES) {
      expect(
        authorizeSelection({
          mode,
          action: 'manage_connections',
          grants: { [mode]: ['manage_connections'] },
        }),
      ).toBe(false);
      expect(
        authorizeSelection({
          mode,
          action: 'change_permissions',
          grants: { [mode]: ['change_permissions'] },
        }),
      ).toBe(false);
    }
  });

  it('rejects unknown or malformed data and does not mutate grants', () => {
    const grants = { locked: ['choose_preset'] };
    expect(authorizeSelection({ mode: 'locked', action: 'choose_preset', grants })).toBe(false);
    expect(grants).toEqual({ locked: ['choose_preset'] });
    for (const input of [
      null,
      {},
      { mode: 'unknown', action: 'choose_preset', grants },
      { mode: 'locked', action: 'unknown', grants },
      { mode: 'locked', action: 'choose_preset', grants: { locked: 'choose_preset' } },
      { mode: 'locked', action: 'choose_preset', grants: { locked: ['choose_preset', 'unknown'] } },
    ]) {
      expect(authorizeSelection(input)).toBe(false);
    }
  });

  it('requires the exact action grant without implied hierarchy', () => {
    const grants = { advanced: ['build_workflow'] };
    expect(
      authorizeSelection({
        mode: 'advanced' satisfies SelectionMode,
        action: 'build_workflow',
        grants,
      }),
    ).toBe(true);
    expect(authorizeSelection({ mode: 'advanced', action: 'choose_model', grants })).toBe(false);
  });
});
