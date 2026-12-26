import { expect, it } from 'vitest';
import {
  SELECTION_MODES,
  authorizeSelection,
  ThreatSentinelOutputSchema,
  type SelectionMode,
  type ThreatSentinelOutput,
} from '../src/index.js';

it('exports selection decisions and the ThreatSentinel contract together', () => {
  const mode: SelectionMode = 'locked';
  expect(SELECTION_MODES).toContain(mode);
  expect(authorizeSelection({ mode, action: 'choose_model', grants: {} })).toBe(false);

  const output: ThreatSentinelOutput = { findings: [] };
  expect(ThreatSentinelOutputSchema.parse(output)).toEqual(output);
});
