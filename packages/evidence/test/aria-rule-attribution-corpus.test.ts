import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mapExecutedEslintAriaEvidence } from '../src/eslint-aria-mapping.js';

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/aria-rule-attribution-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: string;
  mapping: {
    version: string;
    rules: {
      tool: string;
      toolVersion: string;
      rule: string;
      findingType: 'semantics' | 'aria';
      wcag: string[];
    }[];
  };
  cases: {
    id: string;
    provenance: { toolName: string; toolVersion: string; tier: 0 };
    repositoryRoot: string;
    changedFiles: { path: string; lines: { start: number; end: number }[] }[];
    report: unknown;
    expectedStatus: 'complete' | 'incomplete' | 'rejected';
    expectedReason?: string;
    expectedUnlocatable?: number;
    labels: {
      rule: string;
      location: { path: string; line: number };
      mapping: 'mapped' | 'unmapped';
      wcag: string[];
      changed: boolean;
    }[];
  }[];
};

function observationKey(value: {
  rule: string;
  location: { path: string; line: number };
  mapping: 'mapped' | 'unmapped';
  wcag: readonly string[];
}): string {
  return JSON.stringify([
    value.rule,
    value.location.path,
    value.location.line,
    value.mapping,
    value.wcag,
  ]);
}

function matchOneToOne(
  labels: (typeof corpus.cases)[number]['labels'],
  observations: {
    rule: string;
    location: { path: string; line: number };
    mapping: 'mapped' | 'unmapped';
    wcag: readonly string[];
  }[],
): boolean {
  const remaining = observations.map(observationKey);
  for (const label of labels) {
    const index = remaining.indexOf(observationKey(label));
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  return remaining.length === 0;
}

describe('executed ESLint ARIA attribution corpus v1', () => {
  it('matches independently labeled observations one to one and checks coverage metadata', () => {
    expect(corpus.version).toBe('aria-rule-attribution-corpus-v1');
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    const unavailable: string[] = [];

    for (const example of corpus.cases) {
      if (example.expectedStatus === 'rejected') {
        let reason = '';
        try {
          mapExecutedEslintAriaEvidence({
            provenance: example.provenance,
            repositoryRoot: example.repositoryRoot,
            changedFiles: example.changedFiles,
            mappings: corpus.mapping,
            report: Buffer.from(JSON.stringify(example.report)),
          });
        } catch (error) {
          reason = error instanceof Error ? error.message : String(error);
        }
        expect(reason).toContain(example.expectedReason);
        unavailable.push(example.id);
        continue;
      }

      const result = mapExecutedEslintAriaEvidence({
        provenance: example.provenance,
        repositoryRoot: example.repositoryRoot,
        changedFiles: example.changedFiles,
        mappings: corpus.mapping,
        report: Buffer.from(JSON.stringify(example.report)),
      });
      expect(result.status).toBe(example.expectedStatus);
      expect(result.mappingVersion).toBe(corpus.mapping.version);
      if (result.status === 'incomplete') {
        expect(result.reason).toBe(example.expectedReason);
        expect(result.unlocatableResults).toBe(example.expectedUnlocatable);
        unavailable.push(example.id);
        continue;
      }

      const actual = result.diagnostics.map((diagnostic) => ({
        rule: diagnostic.rule,
        location: diagnostic.location,
        mapping: diagnostic.mapping,
        wcag: diagnostic.wcag,
      }));
      expect(matchOneToOne(example.labels, actual)).toBe(true);
      if (example.labels.length === 0 && actual.length === 0) unavailable.push(example.id);
      for (const label of example.labels) {
        const lineChanged = example.changedFiles.some(
          (file) =>
            file.path === label.location.path &&
            file.lines.some(
              (range) => range.start <= label.location.line && range.end >= label.location.line,
            ),
        );
        expect(lineChanged).toBe(label.changed);
      }
      truePositives += example.labels.length;
      falsePositives += Math.max(0, actual.length - example.labels.length);
      falseNegatives += Math.max(0, example.labels.length - actual.length);
    }

    expect(unavailable).toEqual(['missing-coordinates', 'clean-output', 'wrong-tool-provenance']);
    expect({ truePositives, falsePositives, falseNegatives }).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
    });

    const labels = corpus.cases.find(({ id }) => id === 'mapped-violation-on-changed-code')!.labels;
    const observation = {
      rule: labels[0]!.rule,
      location: labels[0]!.location,
      mapping: labels[0]!.mapping,
      wcag: labels[0]!.wcag,
    };
    expect(matchOneToOne([{ ...labels[0]!, rule: 'synthetic/altered-label' }], [observation])).toBe(
      false,
    );
  });
});
