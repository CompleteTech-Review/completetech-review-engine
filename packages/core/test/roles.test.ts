import { describe, expect, it } from 'vitest';
import { ROLE_BY_KEY, ROLE_CATALOG, ROLE_KEYS, RoleKeySchema } from '../src/index.js';

describe('role model', () => {
  it('defines the seven canonical roles exactly once', () => {
    expect(ROLE_CATALOG).toHaveLength(7);
    expect(ROLE_CATALOG.map((role) => role.key).sort()).toEqual([...ROLE_KEYS].sort());
    expect(new Set(ROLE_CATALOG.map((role) => role.name)).size).toBe(7);
    for (const role of ROLE_CATALOG) {
      expect(role.name.length).toBeGreaterThan(0);
      expect(role.description.length).toBeGreaterThan(0);
      expect(ROLE_BY_KEY[role.key]).toBe(role);
    }
  });

  it('accepts only the canonical role keys', () => {
    for (const key of ROLE_KEYS) {
      expect(RoleKeySchema.parse(key)).toBe(key);
    }
    expect(() => RoleKeySchema.parse('super_admin')).toThrow();
  });
});
