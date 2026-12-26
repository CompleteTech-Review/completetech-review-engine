import { describe, expect, it } from 'vitest';
import { authorizeSelection, SELECTION_MODES, type SelectionMode } from '../src/index.js';

describe('selection mode authorization', () => {
  const actions = [
    'choose_preset',
    'choose_model',
    'customize_agent',
    'build_workflow',
    'advanced_configuration',
  ] as const;

  it.each(SELECTION_MODES)('isolates every action and grant in %s', (mode) => {
    for (const action of actions) {
      for (const grantMode of SELECTION_MODES) {
        const grants = Object.freeze({ [grantMode]: Object.freeze([action]) });
        expect(authorizeSelection({ mode, action, grants })).toBe(
          mode !== 'locked' && mode === grantMode,
        );
        expect(grants).toEqual({ [grantMode]: [action] });
      }
      for (const otherAction of actions.filter((candidate) => candidate !== action)) {
        const grants = Object.freeze({ [mode]: Object.freeze([otherAction]) });
        expect(authorizeSelection({ mode, action, grants })).toBe(false);
        expect(grants).toEqual({ [mode]: [otherAction] });
      }
      expect(authorizeSelection({ mode, action, grants: {} })).toBe(false);
    }
  });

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

  it('rejects unsupported own grant keys even alongside a matching grant', () => {
    for (const key of ['__proto__', 'unknown']) {
      const grants = JSON.parse(`{"model_choice":["choose_model"],"${key}":[]}`) as unknown;
      expect(authorizeSelection({ mode: 'model_choice', action: 'choose_model', grants })).toBe(
        false,
      );
    }
    for (const key of ['hidden', Symbol('unknown')]) {
      const grants = { model_choice: ['choose_model'] };
      Object.defineProperty(grants, key, { value: [] });
      expect(authorizeSelection({ mode: 'model_choice', action: 'choose_model', grants })).toBe(
        false,
      );
    }
  });

  it('denies a matching action inherited through a hole', () => {
    const actions = new Array<string>(1);
    Object.setPrototypeOf(actions, ['choose_model']);
    const grants = { advanced: actions };
    expect(authorizeSelection({ mode: 'advanced', action: 'choose_model', grants })).toBe(false);
  });

  it('rejects a mode getter without letting it remove an invalid grant', () => {
    let calls = 0;
    const grants = {
      get advanced() {
        calls++;
        Reflect.deleteProperty(this, 'locked');
        return ['choose_model'];
      },
      locked: 123,
    };
    const allowed = authorizeSelection({ mode: 'advanced', action: 'choose_model', grants });
    expect(calls).toBe(0);
    expect(allowed).toBe(false);
    expect(grants.locked).toBe(123);
  });

  it('rejects an action getter without letting it truncate the list', () => {
    let calls = 0;
    const actions = ['choose_model', 'unknown'];
    Object.defineProperty(actions, 0, {
      get() {
        calls++;
        actions.length = 1;
        return 'choose_model';
      },
    });
    const grants = { advanced: actions };
    const allowed = authorizeSelection({ mode: 'advanced', action: 'choose_model', grants });
    expect(calls).toBe(0);
    expect(allowed).toBe(false);
    expect(actions).toHaveLength(2);
  });

  it('does not let a length read hide an invalid action', () => {
    const actions = new Proxy(['choose_model', 'unknown'], {
      get(target, key, receiver) {
        return key === 'length' ? 1 : Reflect.get(target, key, receiver);
      },
    });
    const grants = { advanced: actions };
    expect(authorizeSelection({ mode: 'advanced', action: 'choose_model', grants })).toBe(false);
  });

  it('denies a forged length descriptor that hides an invalid action', () => {
    const actions = new Proxy(['choose_model', 'unknown'], {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        return key === 'length' ? { ...descriptor, value: 1 } : descriptor;
      },
    });
    const grants = { advanced: actions };
    expect(authorizeSelection({ mode: 'advanced', action: 'choose_model', grants })).toBe(false);
  });

  it('denies a grants proxy that hides a malformed entry', () => {
    const grants = new Proxy(
      { advanced: ['choose_model'], locked: 123 },
      { ownKeys: () => ['advanced'] },
    );
    expect(authorizeSelection({ mode: 'advanced', action: 'choose_model', grants })).toBe(false);
  });

  it('denies a request proxy that hides an unsupported field', () => {
    const input = new Proxy(
      {
        mode: 'advanced',
        action: 'choose_model',
        grants: { advanced: ['choose_model'] },
        extra: true,
      },
      { ownKeys: () => ['mode', 'action', 'grants'] },
    );
    expect(authorizeSelection(input)).toBe(false);
  });

  it('does not accept inherited parsed grants', () => {
    Object.defineProperty(Object.prototype, 'advanced', {
      value: ['choose_model'],
      configurable: true,
    });
    try {
      expect(authorizeSelection({ mode: 'advanced', action: 'choose_model', grants: {} })).toBe(
        false,
      );
    } finally {
      delete (Object.prototype as { advanced?: unknown }).advanced;
    }
  });

  it('requires own data properties and denies inspection or parsing errors', () => {
    const inherited = Object.assign(Object.create({ grants: { advanced: ['choose_model'] } }), {
      mode: 'advanced',
      action: 'choose_model',
    });
    expect(authorizeSelection(inherited)).toBe(false);
    expect(
      authorizeSelection({
        mode: 'advanced',
        get action() {
          throw new Error('getter');
        },
        grants: { advanced: ['choose_model'] },
      }),
    ).toBe(false);
    expect(
      authorizeSelection(
        new Proxy(
          {},
          {
            ownKeys() {
              throw new Error('inspection');
            },
          },
        ),
      ),
    ).toBe(false);
    expect(
      authorizeSelection({
        mode: 'advanced',
        action: 'choose_model',
        grants: new Proxy(
          {},
          {
            ownKeys() {
              throw new Error('parsing');
            },
          },
        ),
      }),
    ).toBe(false);
  });

  it('rejects hidden known grant entries even with a matching grant', () => {
    const grants = { advanced: ['choose_model'] };
    Object.defineProperty(grants, 'locked', { value: 123 });
    expect(authorizeSelection({ mode: 'advanced', action: 'choose_model', grants })).toBe(false);
  });
});
