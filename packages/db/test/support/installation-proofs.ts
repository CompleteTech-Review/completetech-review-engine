import { readFileSync } from 'node:fs';

// Each title is a concrete Vitest result, including the suspended parameter of it.each.
export const proofs: Record<string, string[]> = {
  'admitted-capture-reader.pg.test.ts': [
    'rejects closed PRs, archived repositories, suspended installations and removed binding',
  ],
  'commit-snapshot-store.test.ts': [
    'denies unavailable trusted authority (suspended)',
    'rejects suspension after reading the snapshot binding hint and before locking the installation',
  ],
  'identity-session-store.test.ts': [
    'uses current membership and app binding while keeping the privilege fingerprint repo-independent',
    'keeps snapshots scoped, invalidates old workers and rechecks current access',
    'denies review metadata on suspension with a current permission snapshot and checks identity',
  ],
  'planner-store.test.ts': [
    'releases only definite pre-send work and rejects revoked or stale authorities',
  ],
  'review-config-store.pg.test.ts': [
    'binds an admitted capture once and rejects suspension even with an active Planner installation',
  ],
  'shared-context-artifact-store.pg.test.ts': [
    'denies execution and first shared context creation after suspension and retries safely',
  ],
  'webhook-inbox.test.ts': [
    'rejects suspension in the tenant transaction after resolving a webhook route',
  ],
  'workflow-handoff.integration.test.ts': [
    'rechecks repository authority after admission and before every transition',
  ],
  'installation-lifecycle.test.ts': [
    'suspends, removes this installation bindings and makes subsequent state unavailable to route lookup',
  ],
  'snapshot-immutability.test.ts': ['rejects a new capture for suspended authority'],
  'evidence-upload-admission.pg.test.ts': [
    'denies a valid upload on suspension, consumes replay and shares quota',
  ],
};

interface Result {
  success?: boolean;
  testResults?: { name: string; assertionResults: { title: string; status: string }[] }[];
}
export function checkProofs(report: Result): void {
  if (!report.success || !Array.isArray(report.testResults)) throw new Error('Proof run failed');
  for (const [file, titles] of Object.entries(proofs)) {
    const suites = report.testResults.filter((suite) => suite.name.endsWith(`/test/${file}`));
    if (suites.length !== 1 || !Array.isArray(suites[0]?.assertionResults))
      throw new Error(`Missing proof suite: ${file}`);
    for (const title of titles) {
      const cases = suites[0].assertionResults.filter((test) => test.title === title);
      if (cases.length !== 1 || cases[0]?.status !== 'passed')
        throw new Error(`Proof did not pass exactly once: ${file}: ${title}`);
    }
  }
}
export function checkProofFile(path: string): void {
  checkProofs(JSON.parse(readFileSync(path, 'utf8')) as Result);
}
