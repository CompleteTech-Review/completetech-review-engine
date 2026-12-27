import { expect, it } from 'vitest';
import * as registry from '../src/index.js';
import { validateIndependentPools, validateIndependentVotes } from '../src/independence.js';
import { createProbeSchedule } from '../src/probe-schedule.js';

it('exports probe scheduling and independent vote validation together', () => {
  expect(registry.createProbeSchedule).toBe(createProbeSchedule);
  expect(registry.validateIndependentVotes).toBe(validateIndependentVotes);
  expect(registry.validateIndependentPools).toBe(validateIndependentPools);
});
