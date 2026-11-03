import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMockReview } from './pipeline.js';
import { composeConsolidatedReview, storeDryRunPayload } from './publisher.js';
import type { ReviewInput } from './types.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const fixturePath = resolve(process.argv[2] ?? join(repoRoot, 'fixtures/mock-pr.json'));
const input = JSON.parse(readFileSync(fixturePath, 'utf8')) as ReviewInput;

const result = await runMockReview(input);
const payload = composeConsolidatedReview(result);
const artifact = storeDryRunPayload(payload, join(repoRoot, '.artifacts/mock-review'));

process.stdout.write(
  `${JSON.stringify(
    {
      runId: result.runId,
      headSha: result.headSha,
      execution: result.execution.status,
      decision: result.decision.blocking ? 'blocking' : 'non-blocking',
      workflowState: payload.summary.workflowState,
      completion: payload.summary.completion,
      findings: result.findings.length,
      dryRun: payload.dryRun,
      writes: payload.writes.length,
      artifact,
    },
    null,
    2,
  )}\n`,
);
