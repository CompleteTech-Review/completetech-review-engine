import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkProofs, proofs } from './support/installation-proofs.js';

describe('installation suspension evidence', () => {
  it('requires each named PostgreSQL proof to pass exactly once', () => {
    const report = {
      success: true,
      testResults: Object.entries(proofs).map(([name, titles]) => ({
        name: `/repo/test/${name}`,
        assertionResults: titles.map((title) => ({ title, status: 'passed' })),
      })),
    };
    expect(() => checkProofs(report)).not.toThrow();
    const inbox = report.testResults.find((suite) =>
      suite.name.endsWith('/webhook-inbox.test.ts'),
    )!;
    const inboxResults = inbox.assertionResults;
    inbox.assertionResults = [
      {
        title:
          'fails closed for unknown, mismatched, suspended, archived, and foreign repository bindings',
        status: 'passed',
      },
    ];
    expect(() => checkProofs(report)).toThrow('Proof did not pass exactly once: webhook-inbox');
    inbox.assertionResults = inboxResults;
    const upload = report.testResults.find((suite) =>
      suite.name.endsWith('/evidence-upload-admission.pg.test.ts'),
    )!;
    upload.assertionResults[0]!.status = 'pending';
    expect(() => checkProofs(report)).toThrow();
    upload.assertionResults[0]!.status = 'passed';
    upload.assertionResults = [];
    expect(() => checkProofs(report)).toThrow();
  });
  it('requires the post-hint snapshot proof even if the initial lookup proof passes', () => {
    const report = {
      success: true,
      testResults: Object.entries(proofs).map(([name, titles]) => ({
        name: `/repo/test/${name}`,
        assertionResults: titles
          .filter(
            (title) =>
              name !== 'commit-snapshot-store.test.ts' ||
              title === 'denies unavailable trusted authority (suspended)',
          )
          .map((title) => ({ title, status: 'passed' })),
      })),
    };
    expect(() => checkProofs(report)).toThrow(
      'Proof did not pass exactly once: commit-snapshot-store.test.ts',
    );
  });
  it('documents the absence of an automatic authority query inventory', () => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/installation-lifecycle.md', import.meta.url),
      'utf8',
    );
    expect(doc).toMatch(/There is no automatic inventory of installation authority queries yet/);
    expect(existsSync(new URL('./installation-suspension-gates.test.ts', import.meta.url))).toBe(
      false,
    );
  });
});
