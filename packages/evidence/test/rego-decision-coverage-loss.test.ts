import { describe, expect, it } from 'vitest';
import {
  compareRegoDecisionCoverage,
  type RegoDecisionCoverageRun,
} from '../src/rego-decision-coverage-loss.js';
import type {
  PolicyControlMappingTable,
  PolicyMappingRevisions,
} from '../src/policy-control-mapping.js';

const revisions: PolicyMappingRevisions = {
  policyBundle: 'trustkeeper-authz',
  policyBundleRevision: '2026.12.1+build.4',
  standard: 'owasp-asvs',
  standardRevision: '4.0.3',
};
const mappings: PolicyControlMappingTable = {
  version: '1.0.0',
  entries: [
    {
      policyBundle: revisions.policyBundle,
      policyBundleRevision: revisions.policyBundleRevision,
      standard: revisions.standard,
      standardRevision: revisions.standardRevision,
      ruleId: 'authz.retained',
      controlIds: ['V4.2.1'],
    },
  ],
};
const inventory = {
  policyBundle: revisions.policyBundle,
  policyBundleRevision: revisions.policyBundleRevision,
  ruleIds: [
    'authz.became_clear',
    'authz.became_missing',
    'authz.became_undefined',
    'authz.became_failed',
    'authz.became_conflicting',
    'authz.became_unattributable',
    'authz.retained',
  ],
};
const previous: RegoDecisionCoverageRun = {
  revisions,
  mappings,
  inventory,
  decisions: [
    {
      ruleId: 'authz.became_clear',
      outcome: 'violation',
      location: { path: 'src/became-clear.ts', line: 3 },
    },
    {
      ruleId: 'authz.became_missing',
      outcome: 'violation',
      location: { path: 'src/missing.ts', line: 4 },
    },
    { ruleId: 'authz.became_undefined', outcome: 'clear' },
    {
      ruleId: 'authz.became_failed',
      outcome: 'violation',
      location: { path: 'src/failed.ts', line: 6 },
    },
    {
      ruleId: 'authz.became_conflicting',
      outcome: 'violation',
      location: { path: 'src/conflict.ts', line: 8 },
    },
    {
      ruleId: 'authz.became_unattributable',
      outcome: 'violation',
      location: { path: 'src/unattributed.ts', line: 10 },
    },
    {
      ruleId: 'authz.retained',
      outcome: 'violation',
      location: { path: 'src/retained.ts', line: 12 },
    },
  ],
};
const head: RegoDecisionCoverageRun = {
  ...previous,
  decisions: [
    { ruleId: 'authz.became_clear', outcome: 'clear' },
    { ruleId: 'authz.became_undefined', outcome: 'undefined' },
    { ruleId: 'authz.became_failed', outcome: 'failed' },
    { ruleId: 'authz.became_conflicting', outcome: 'clear' },
    {
      ruleId: 'authz.became_conflicting',
      outcome: 'violation',
      location: { path: 'src/conflict.ts', line: 8 },
    },
    {
      ruleId: 'authz.became_unattributable',
      outcome: 'violation',
      attributed: false,
      location: { path: 'src/unattributed.ts', line: 10 },
    },
    {
      ruleId: 'authz.retained',
      outcome: 'violation',
      location: { path: 'src/retained.ts', line: 12 },
    },
  ],
};

describe('rego-decision-coverage-loss', () => {
  it('separates loss of coverage from violations that became clear and is order independent', () => {
    const result = compareRegoDecisionCoverage({ previous, head });
    expect(result.available).toBe(true);
    if (!result.available) return;
    expect(result.lostCoverage).toEqual([
      {
        ruleId: 'authz.became_conflicting',
        previousStatus: 'violation',
        headStatus: 'conflicting',
        previousLocations: [{ path: 'src/conflict.ts', line: 8 }],
      },
      {
        ruleId: 'authz.became_failed',
        previousStatus: 'violation',
        headStatus: 'failed',
        previousLocations: [{ path: 'src/failed.ts', line: 6 }],
      },
      {
        ruleId: 'authz.became_missing',
        previousStatus: 'violation',
        headStatus: 'missing',
        previousLocations: [{ path: 'src/missing.ts', line: 4 }],
      },
      {
        ruleId: 'authz.became_unattributable',
        previousStatus: 'violation',
        headStatus: 'unattributable',
        previousLocations: [{ path: 'src/unattributed.ts', line: 10 }],
      },
      {
        ruleId: 'authz.became_undefined',
        previousStatus: 'clear',
        headStatus: 'undefined',
        previousLocations: [],
      },
    ]);
    expect(result.violationBecameClear).toEqual([
      {
        ruleId: 'authz.became_clear',
        previousLocations: [{ path: 'src/became-clear.ts', line: 3 }],
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/static_tool|compliant|verdict|V4\.2\.1/);
  });

  it('marks changed bundle revisions or mapping revisions unavailable', () => {
    const bundleChanged = compareRegoDecisionCoverage({
      previous,
      head: {
        ...head,
        inventory: { ...inventory, policyBundleRevision: '2026.12.1+build.5' },
        revisions: { ...revisions, policyBundleRevision: '2026.12.1+build.5' },
      },
    });
    expect(bundleChanged).toEqual({ available: false, reason: 'bundle-revision-mismatch' });
    const mappingChanged = compareRegoDecisionCoverage({
      previous,
      head: { ...head, revisions: { ...revisions, standardRevision: '5.0.0' } },
    });
    expect(mappingChanged).toEqual({ available: false, reason: 'mapping-revision-mismatch' });
  });

  it('marks different rule inventories unavailable independent of order', () => {
    const result = compareRegoDecisionCoverage({
      previous,
      head: {
        ...head,
        inventory: { ...inventory, ruleIds: [...inventory.ruleIds].reverse().slice(1) },
      },
    });
    expect(result).toEqual({ available: false, reason: 'rule-inventory-mismatch' });
  });

  it('is stable when duplicate evidence is reordered and drops non-normalized metadata', () => {
    const noisy: RegoDecisionCoverageRun = {
      ...head,
      inventory: { ...inventory, note: 'private bundle detail' } as typeof inventory,
      decisions: [
        ...head.decisions.map((entry) => ({ ...entry, message: 'private text' })),
        ...head.decisions.slice(0, 2),
      ],
    } as RegoDecisionCoverageRun;
    const forward = compareRegoDecisionCoverage({ previous, head: noisy });
    const reversed = compareRegoDecisionCoverage({
      previous,
      head: { ...noisy, decisions: [...noisy.decisions].reverse() },
    });
    expect(forward).toEqual(reversed);
    expect(JSON.stringify(forward)).not.toContain('private');
  });
});
