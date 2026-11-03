import { describe, expect, it } from 'vitest';
import {
  AGENT_CATALOG,
  AGENT_COUNT,
  DEFAULT_POLICY,
  POLICY_SCOPE_ORDER,
  POLICY_SCOPE_REFERENCE,
  POLICY_SETTING_REFERENCE,
} from '../src/index.js';

describe('customer documentation reference', () => {
  it('describes all 30 agents exactly once', () => {
    expect(AGENT_CATALOG).toHaveLength(AGENT_COUNT);

    const numbers = AGENT_CATALOG.map((agent) => agent.number).sort((left, right) => left - right);
    expect(numbers).toEqual(Array.from({ length: AGENT_COUNT }, (_, index) => index + 1));
    expect(new Set(AGENT_CATALOG.map((agent) => agent.key)).size).toBe(AGENT_COUNT);
    expect(new Set(AGENT_CATALOG.map((agent) => agent.name)).size).toBe(AGENT_COUNT);

    for (const agent of AGENT_CATALOG) {
      expect(agent.key).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(agent.name.length).toBeGreaterThan(0);
      expect(agent.discipline.length).toBeGreaterThan(0);
      expect(agent.description.length).toBeGreaterThan(20);
      expect(['M1', 'M3']).toContain(agent.milestone);
    }

    expect(AGENT_CATALOG.filter((agent) => agent.milestone === 'M1')).toHaveLength(5);
  });

  it('documents every policy setting with its real default', () => {
    expect(POLICY_SETTING_REFERENCE.map((setting) => setting.key).sort()).toEqual(
      (Object.keys(DEFAULT_POLICY) as Array<keyof typeof DEFAULT_POLICY>).sort(),
    );

    for (const setting of POLICY_SETTING_REFERENCE) {
      expect(setting.label.length).toBeGreaterThan(0);
      expect(setting.description.length).toBeGreaterThan(10);
      expect(setting.defaultValue).toEqual(DEFAULT_POLICY[setting.key]);
    }
  });

  it('documents every policy scope in resolution order', () => {
    expect(POLICY_SCOPE_REFERENCE.map((reference) => reference.scope)).toEqual([
      ...POLICY_SCOPE_ORDER,
    ]);
    for (const reference of POLICY_SCOPE_REFERENCE) {
      expect(reference.description.length).toBeGreaterThan(10);
    }
  });
});
