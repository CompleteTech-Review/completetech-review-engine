import { describe, expect, it } from 'vitest';
import { isOperationalArchiveCandidate, type HistoryRetentionRow } from '../src/index.js';

const day = 24 * 60 * 60 * 1000;
const at = 200 * day;
const row = (overrides: Partial<HistoryRetentionRow> = {}): HistoryRetentionRow => ({
  id: 'fictional-a',
  tier: 'operational',
  state: 'terminal',
  terminalAt: 110 * day,
  tenantHold: 'clear',
  recordHold: 'clear',
  additionalRetentionUntil: 'none',
  dependenciesComplete: true,
  referencingIds: [],
  ...overrides,
});
const eligible = (rows: HistoryRetentionRow[]) =>
  isOperationalArchiveCandidate({ rows, rootId: 'fictional-a', at });

describe('ordinary operational archive candidate', () => {
  it('accepts the 90-day boundary and rejects an instant before it', () => {
    expect(eligible([row()])).toBe(true);
    expect(eligible([row({ terminalAt: 110 * day + 1 })])).toBe(false);
  });
  it('fails closed for active or unknown state and holds', () => {
    for (const change of [
      { state: 'active' },
      { state: 'unknown' },
      { terminalAt: null },
      { tenantHold: 'held' },
      { tenantHold: 'unknown' },
      { recordHold: 'held' },
      { recordHold: 'unknown' },
      { additionalRetentionUntil: 'unknown' },
      { additionalRetentionUntil: at + 1 },
    ] as Partial<HistoryRetentionRow>[])
      expect(eligible([row(change)])).toBe(false);
    expect(eligible([row({ additionalRetentionUntil: at })])).toBe(true);
  });
  it('requires complete eligible referencing closure across tiers', () => {
    const parent = row({ referencingIds: ['fictional-b'] });
    const child = row({ id: 'fictional-b' });
    expect(eligible([parent, child])).toBe(true);
    expect(eligible([parent])).toBe(false);
    expect(eligible([parent, row({ id: 'fictional-b', tier: 'other' })])).toBe(false);
    expect(eligible([parent, row({ id: 'fictional-b', dependenciesComplete: false })])).toBe(false);
    expect(eligible([parent, row({ id: 'fictional-b', referencingIds: ['fictional-c'] })])).toBe(
      false,
    );
    expect(eligible([parent, row({ id: 'fictional-b', recordHold: 'held' })])).toBe(false);
  });
  it('fails closed across branches, cycles, holds and ambiguous identities', () => {
    const parent = row({ referencingIds: ['fictional-b', 'fictional-c'] });
    const b = row({ id: 'fictional-b', referencingIds: ['fictional-a'] });
    const c = row({ id: 'fictional-c' });
    expect(eligible([parent, b, c])).toBe(true);
    expect(eligible([parent, b, row({ id: 'fictional-c', tenantHold: 'held' })])).toBe(false);
    expect(eligible([parent, b, row({ id: 'fictional-c', recordHold: 'unknown' })])).toBe(false);
    expect(eligible([parent, b])).toBe(false);
    expect(eligible([parent, b, c, c])).toBe(false);
  });
});
