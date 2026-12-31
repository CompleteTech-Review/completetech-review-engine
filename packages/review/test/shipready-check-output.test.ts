import { computeAgentDecision, deriveWorkflowState, type SpecialistResultInput } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import { CHECK_OUTPUT_TEXT_LIMIT } from '../src/check-output-bounds.js';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { runMockReview } from '../src/pipeline.js';
import {
  BoundedCheckOutputSchema,
  parsePersistablePublicationOutputs,
} from '../src/publication-schema.js';
import { composeConsolidatedReview } from '../src/publisher.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import { createShipReadyCheckOutput } from '../src/shipready-check-output.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';

const headSha = 'a'.repeat(40);
const binding = { installationId: 1, repositoryId: 2, baseBranch: 'main', headSha };
const requirement = {
  context: 'verify',
  integrationId: 10,
  rulesetId: 4,
  rulesetSourceType: 'Repository',
  rulesetSource: 'sample/repo',
};
const passed = {
  id: 1,
  appId: 10,
  headSha,
  name: 'verify',
  status: 'completed',
  conclusion: 'success',
} as const;

function readers(
  requirements: BaseBranchRulesProjection['requirements'] = [requirement],
  runs: CheckInventory['runs'] = [passed],
) {
  return {
    readBinding: vi.fn(async () => binding),
    readRules: vi.fn(async () => ({ repositoryId: 2, baseBranch: 'main', requirements })),
    readChecks: vi.fn(async () => ({ installationId: 1, repositoryId: 2, headSha, runs })),
  };
}

// Only the output changes on the existing COMMENT-only artifact.
async function complete(
  specialists: SpecialistResultInput[],
  sources: ShipReadyHeadRevalidationReaders,
) {
  const result = await runMockReview({
    tenantId: 'sample',
    repository: 'sample/repo',
    pullRequestNumber: 7,
    headSha,
    files: [{ path: 'src/example.ts', content: 'export const example = true;' }],
    specialists,
    failureMode: 'fail_open',
    reviewEventPolicy: 'state_driven',
  });
  const payload = composeConsolidatedReview(result);
  const { evaluations, reasons, ...decision } = result.decision;
  const output = await createShipReadyCheckOutput(
    {
      decision: { ...decision, reasons: [...reasons], findingEvaluations: [...evaluations] },
      workflow: result.workflowState,
    },
    binding,
    sources,
  );
  expect(BoundedCheckOutputSchema.parse(output)).toEqual(output);
  const check = { ...payload.check, output };
  const { review } = parsePersistablePublicationOutputs({ ...payload, check });
  expect(review.event).toBe('COMMENT');

  const writes: unknown[] = [];
  let record: CheckRunRecord;
  const writer: CheckRunWriter = {
    async create(request) {
      writes.push(request.status);
      record = {
        id: 9,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        detailsUrl: request.details_url,
        status: request.status,
        conclusion: null,
      };
      return record;
    },
    async get() {
      return record;
    },
    async appendAnnotations(id, body, items) {
      writes.push({ id, body, items });
    },
    async update(id, request) {
      writes.push({ id, ...request });
      record = {
        ...record,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      return record;
    },
  };
  const { runId } = result;
  const lifecycle = createAggregateCheckLifecycle(writer, {
    runId,
    headSha,
    dashboardOrigin: 'https://dashboard.example.test',
  });
  await lifecycle.queue();
  await lifecycle.start();
  const annotations = [
    {
      path: 'src/example.ts',
      start_line: 1,
      end_line: 1,
      annotation_level: 'notice',
      message: 'Example',
    },
  ] as const;
  const completed = await lifecycle.complete({ runId, check, annotations });
  expect(completed).toMatchObject({
    name: AGGREGATE_CHECK_NAME,
    headSha,
    conclusion: payload.check.conclusion,
  });
  expect(writes).toEqual([
    'queued',
    expect.objectContaining({ id: 9, status: 'in_progress' }),
    { id: 9, body: output, items: annotations },
    expect.objectContaining({
      id: 9,
      status: 'completed',
      conclusion: payload.check.conclusion,
      output,
    }),
  ]);
  return { ...output, conclusion: completed.conclusion };
}

describe('ShipReady aggregate check output', () => {
  it('keeps required work blocking despite passing checks and includes unfinished optional work', async () => {
    const sources = readers();
    const { title, summary, text, conclusion } = await complete(
      [
        { agentId: 'security', status: 'missing' },
        { agentId: 'build', status: 'completed' },
        { agentId: 'style', required: false, status: 'skipped' },
        { agentId: 'docs', required: false, status: 'completed' },
      ],
      sources,
    );
    expect(sources.readBinding).toHaveBeenCalledTimes(2);
    expect(conclusion).toBe('action_required');
    expect(title).toContain('incomplete');
    expect(summary).toContain('Workflow state: incomplete');
    expect(summary).toContain('Blocking: true');
    expect(summary).toContain('Requires human review: true');
    expect(summary).toContain('Required checks: ready');
    expect(summary).toContain(
      'Unresolved workflow blockers\n\n- missing required specialist: security',
    );
    expect(summary).not.toContain('style');
    expect(text).toContain(
      'Incomplete work\n\n- missing required specialist: security\n- skipped optional specialist: style',
    );
    expect(text).toContain('required specialist: build');
    expect(text).toContain('completed optional specialist: docs');
    expect(text).toContain(
      'passed required check: verify (integration 10, ruleset 4, Repository sample/repo)',
    );
  });

  it('puts known blockers before pending, uncertain and passing checks without changing success', async () => {
    const { summary, text, conclusion } = await complete(
      [],
      readers(
        [10, 20, 30, 40, null].map((integrationId) => ({ ...requirement, integrationId })),
        [
          passed,
          { ...passed, id: 2, appId: 20, status: 'queued', conclusion: null },
          { ...passed, id: 3, appId: 30, conclusion: 'failure' },
        ],
      ),
    );
    expect(conclusion).toBe('success');
    expect(summary).toContain('Workflow state: approved');
    expect(summary).toContain('Blocking: false');
    expect(summary).toContain('Requires human review: false');
    expect(summary).toContain('Required checks: unknown');
    expect(summary).toContain('failed required check: verify (integration 30, ruleset 4');
    expect(summary).toContain('missing required check: verify (integration 40, ruleset 4');
    expect(text).toContain('pending required check: verify (integration 20');
    expect(text).toContain('unknown required check: verify (any integration');
    expect(text).toContain('passed required check: verify (integration 10');
    expect(text).toContain('No specialist results supplied');
    expect(text).not.toContain('unavailable');
  });

  it.each(['readRules', 'readChecks', 'readBinding', 'changed head'] as const)(
    'reports unavailable coverage on %s',
    async (failure) => {
      const sources = readers([requirement], []);
      if (failure === 'changed head') {
        sources.readBinding
          .mockResolvedValueOnce(binding)
          .mockResolvedValueOnce({ ...binding, headSha: 'b'.repeat(40) });
      } else {
        sources[failure].mockRejectedValue(new Error('private diagnostic'));
      }
      const { summary, text, conclusion } = await complete(
        [{ agentId: 'security', status: 'failed' }],
        sources,
      );
      expect(conclusion).toBe('failure');
      expect(summary).toContain('Workflow state: failed');
      expect(summary).toContain('Requires human review: false');
      expect(summary).toContain('Required checks: unknown');
      expect(summary).toContain('coverage is unavailable');
      expect(summary + text).not.toMatch(
        /missing required check:|\d+ missing|private diagnostic|no required checks configured/i,
      );
      if (failure === 'readBinding') {
        expect(sources.readRules).not.toHaveBeenCalled();
        expect(sources.readChecks).not.toHaveBeenCalled();
      }
    },
  );

  it('uses each sanitized projection once, including rule provenance and specialist labels', async () => {
    const unsafe =
      'ui_name @reviewer <img src=x> [open](https://example.test/hidden) password=sensitive';
    const { summary, text } = await complete(
      [{ agentId: unsafe + '\n#123\0', status: 'missing' }],
      readers(
        [
          {
            ...requirement,
            context: unsafe,
            rulesetSourceType: '<script>bad</script> @team',
            rulesetSource: unsafe,
          },
        ],
        [],
      ),
    );
    for (const body of [summary, text]) {
      expect(body).toContain('ui\\_name');
      expect(body).not.toMatch(/@reviewer|@team|<img|<script|hidden|sensitive|#123|\0/);
    }
    expect(summary).toContain('missing required check: ui\\_name');
    expect(summary).toContain('integration 10, ruleset 4');
  });

  it('keeps the final emoji at exactly the limit and marks the first omitted entry above it', async () => {
    const specialists = Array.from({ length: 18 }, (_, i) => ({
      agentId: `agent${i.toString().padStart(2, '0')}`,
      status: 'completed' as const,
    }));
    const baseline = await complete(specialists, readers([]));
    const padding = CHECK_OUTPUT_TEXT_LIMIT - Array.from(baseline.text).length;
    const padded = specialists.map(({ agentId, status }, index) => ({
      agentId:
        agentId +
        '🌱'.repeat(
          Math.floor(padding / specialists.length) + (index < padding % specialists.length ? 1 : 0),
        ),
      status,
    }));
    const exact = await complete(padded, readers([]));
    expect(Array.from(exact.text)).toHaveLength(CHECK_OUTPUT_TEXT_LIMIT);
    expect(exact.text.endsWith('🌱')).toBe(true);
    expect(exact.text).not.toContain('[truncated]');
    padded[0]!.agentId += '🌱';
    const over = await complete(padded, readers([]));
    expect(over.text.endsWith('🌱\n… [truncated]')).toBe(true);
    expect(over.text).not.toContain('agent17');
    expect(over.summary).toBe(exact.summary);
  });

  it('preserves the decision and marks each oversized section at Unicode boundaries', async () => {
    const label = '🌱'.repeat(1800);
    const specialists = Array.from({ length: 42 }, (_, i) => ({
      agentId: `review${i}${label}`,
      status: 'missing' as const,
    }));
    const requirements = specialists.map(({ agentId }, i) => ({
      ...requirement,
      context: agentId,
      integrationId: i + 1,
    }));
    const { summary, text, conclusion } = await complete(specialists, readers(requirements, []));
    expect(conclusion).toBe('action_required');
    expect(summary).toContain('Workflow state: incomplete');
    expect(summary).toContain('Blocking: true');
    expect(summary).toContain('Requires human review: true');
    expect(summary).toContain('42 missing');
    expect(summary).toContain('missing required check: review0');
    expect(summary).toContain('missing required specialist: review0');
    expect(summary.match(/\[truncated\]/g)).toHaveLength(3);
    expect(text.match(/\[truncated\]/g)).toHaveLength(2);
    expect(text).toContain('Specialist coverage');
    expect(text).toContain('Incomplete work');
    for (const body of [summary, text]) {
      expect(Array.from(body).length).toBeLessThanOrEqual(CHECK_OUTPUT_TEXT_LIMIT);
      expect(body.length).toBeGreaterThan(CHECK_OUTPUT_TEXT_LIMIT);
      expect(body).not.toMatch(/[\ud800-\udfff]/u);
    }
  });

  it('retains lower precedence blockers and snapshots the workflow before readers run', async () => {
    const decision = computeAgentDecision({
      findings: [
        {
          id: 'unsafe @owner',
          fingerprint: 'synthetic',
          agentId: 'audit',
          title: 'Synthetic blocker',
          body: 'Synthetic evidence',
          severity: 'blocker',
          evidenceLevel: 'static_tool',
          confidence: 1,
          file: 'src/example.ts',
          line: 1,
          status: 'open',
          headSha,
        },
      ],
      mandatoryTools: [{ tool: 'lint', status: 'failed' }],
      budget: { exhausted: true, reasons: ['run_cap'] },
    });
    const workflow = deriveWorkflowState({ decision, requiredSpecialists: ['audit'] });
    const pending = createShipReadyCheckOutput({ decision, workflow }, binding, readers([]));
    workflow.state = 'approved';
    workflow.blocking = false;
    const { summary, text } = await pending;
    expect(summary).toContain('Workflow state: incomplete');
    expect(summary).toContain('Blocking: true');
    expect(summary).toContain('Budget exhausted');
    expect(summary).toContain('unsafe @\u200Bowner');
    expect(summary.indexOf('unsafe')).toBeLessThan(summary.indexOf('Workflow explanation'));
    expect(summary).toContain('failed required tool: lint');
    expect(summary).toContain('missing required specialist: audit');
    expect(summary).toContain('no required checks configured');
    expect(text).toContain('failed required tool: lint');
  });

  it('rejects malformed projections before reading the binding or sources', async () => {
    const sources = readers();
    const decision = computeAgentDecision({ findings: [] });
    const workflow = deriveWorkflowState({ decision });
    await expect(
      createShipReadyCheckOutput(
        { decision, workflow: { ...workflow, reasons: [''] } },
        binding,
        sources,
      ),
    ).rejects.toThrow();
    expect(sources.readBinding).not.toHaveBeenCalled();
    expect(sources.readRules).not.toHaveBeenCalled();
    expect(sources.readChecks).not.toHaveBeenCalled();
  });
});
