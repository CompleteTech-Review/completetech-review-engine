import { readFileSync } from 'node:fs';
import process from 'node:process';
import { URL } from 'node:url';

const bundleFields = ['mode', 'logs', 'spans', 'counters', 'histograms'];
const reviewOutcomes = ['blocking', 'non_blocking', 'incomplete'];

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isScalar(value) {
  return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
}

function isNonEmptyText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isHexId(value, length) {
  return typeof value === 'string' && value.length === length && !/[^0-9a-f]/u.test(value);
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isTimestamp(value) {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function report(diagnostics) {
  return { mode: 'synthetic', ok: diagnostics.length === 0, diagnostics };
}

/**
 * Check one successful mock review capture in emission order. Field names mirror
 * ReviewTelemetry and the in-memory recorder in packages/review/test/telemetry.test.ts.
 */
export function verifyTelemetryStructure(bundle) {
  const diagnostics = [];
  function expect(condition, path, message) {
    if (!condition) diagnostics.push({ path, message });
    return condition;
  }

  if (
    !expect(
      isRecord(bundle) &&
        bundle.mode === 'synthetic' &&
        Object.keys(bundle).length === bundleFields.length &&
        bundleFields.every((field) => Object.hasOwn(bundle, field)),
      '$',
      'Expected a synthetic bundle with logs, spans, counters and histograms.',
    )
  ) {
    return report(diagnostics);
  }

  function readGroup(group, discriminator, names) {
    const records = bundle[group];
    if (
      !expect(
        Array.isArray(records) && records.length === names.length,
        group,
        `Expected ${names.length} records.`,
      )
    ) {
      return undefined;
    }

    const initialErrorCount = diagnostics.length;
    for (const [index, name] of names.entries()) {
      const record = records[index];
      const path = `${group}[${index}]`;
      if (expect(isRecord(record), path, 'Expected an object.')) {
        expect(record[discriminator] === name, `${path}.${discriminator}`, `Expected ${name}.`);
        expect(
          isRecord(record.attributes) && Object.values(record.attributes).every(isScalar),
          `${path}.attributes`,
          'Expected an object of finite scalar attributes.',
        );
      }
    }
    return diagnostics.length === initialErrorCount ? records : undefined;
  }

  function matchAttributes(attributes, path, expected) {
    for (const [key, value] of Object.entries(expected)) {
      expect(
        Object.hasOwn(attributes, key) && attributes[key] === value,
        `${path}.attributes.${key}`,
        'Attribute does not match the mock capture.',
      );
    }
  }

  const logs = readGroup('logs', 'event', [
    'review.run.started',
    'model.call.completed',
    'review.run.completed',
  ]);
  const spans = readGroup('spans', 'name', ['review.run', 'gen_ai.chat']);
  const counters = readGroup('counters', 'name', ['ctr.model.calls', 'ctr.review.runs']);
  const histograms = readGroup('histograms', 'name', ['ctr.model.tokens']);
  if (!logs || !spans || !counters || !histograms) return report(diagnostics);

  const [started, modelCompleted, completed] = logs;
  for (const [index, log] of logs.entries()) {
    const path = `logs[${index}]`;
    expect(log.level === 'info', `${path}.level`, 'Expected an informational event.');
    expect(isTimestamp(log.timestamp), `${path}.timestamp`, 'Expected an ISO UTC timestamp.');
    expect(
      isHexId(log.runId, 32) && log.runId === started.runId,
      `${path}.runId`,
      'Expected the same 32-character run ID across logs.',
    );
    expect(
      isNonEmptyText(log.tenantId) && log.tenantId === started.tenantId,
      `${path}.tenantId`,
      'Expected the same tenant ID across logs.',
    );
  }
  if (logs.every(({ timestamp }) => isTimestamp(timestamp))) {
    expect(
      Date.parse(started.timestamp) <= Date.parse(modelCompleted.timestamp) &&
        Date.parse(modelCompleted.timestamp) <= Date.parse(completed.timestamp),
      'logs',
      'Expected timestamps in capture order.',
    );
  }

  const { repository, pull_request_number: pullRequest, head_sha: headSha } = started.attributes;
  expect(isNonEmptyText(repository), 'logs[0].attributes.repository', 'Expected a repository.');
  expect(
    isCount(pullRequest) && pullRequest > 0,
    'logs[0].attributes.pull_request_number',
    'Expected a positive pull request number.',
  );
  expect(isHexId(headSha, 40), 'logs[0].attributes.head_sha', 'Expected a 40-character head SHA.');

  const {
    model,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
  } = modelCompleted.attributes;
  expect(model === 'mock-reviewer', 'logs[1].attributes.model', 'Expected the mock reviewer.');
  expect(isCount(inputTokens), 'logs[1].attributes.input_tokens', 'Expected a non-negative count.');
  expect(
    isCount(outputTokens),
    'logs[1].attributes.output_tokens',
    'Expected a non-negative count.',
  );

  const { outcome, blocking, workflow_state: workflow, findings } = completed.attributes;
  expect(
    reviewOutcomes.includes(outcome),
    'logs[2].attributes.outcome',
    'Expected a review outcome.',
  );
  expect(typeof blocking === 'boolean', 'logs[2].attributes.blocking', 'Expected a boolean.');
  expect(
    isNonEmptyText(workflow),
    'logs[2].attributes.workflow_state',
    'Expected a workflow state.',
  );
  expect(isCount(findings), 'logs[2].attributes.findings', 'Expected a non-negative count.');

  const identity = { 'ctr.run_id': started.runId, 'ctr.tenant_id': started.tenantId };
  for (const [index, span] of spans.entries()) {
    const path = `spans[${index}]`;
    expect(span.ended === true, `${path}.ended`, 'Expected a closed span.');
    expect(span.status?.status === 'ok', `${path}.status`, 'Expected a successful span.');
    matchAttributes(span.attributes, path, identity);
  }

  const modelIdentity = { 'gen_ai.system': 'ctr-mock', 'gen_ai.request.model': model };
  matchAttributes(spans[0].attributes, 'spans[0]', {
    'ctr.repository': repository,
    'ctr.pull_request_number': pullRequest,
    'ctr.head_sha': headSha,
    'ctr.agent_key': model,
    'ctr.agent_version': '1.0.0',
    'ctr.review.outcome': outcome,
    'ctr.review.blocking': blocking,
    'ctr.review.workflow_state': workflow,
    'ctr.review.findings': findings,
  });
  matchAttributes(spans[1].attributes, 'spans[1]', {
    ...modelIdentity,
    'gen_ai.operation.name': 'chat',
    'gen_ai.usage.input_tokens': inputTokens,
    'gen_ai.usage.output_tokens': outputTokens,
  });

  for (const [index, counter] of counters.entries()) {
    expect(counter.value === 1, `counters[${index}].value`, 'Expected one occurrence.');
  }
  matchAttributes(counters[0].attributes, 'counters[0]', {
    ...modelIdentity,
    outcome: 'completed',
  });
  matchAttributes(counters[1].attributes, 'counters[1]', { outcome, blocking });
  const tokenTotal = histograms[0].value;
  expect(
    isCount(inputTokens) &&
      isCount(outputTokens) &&
      isCount(tokenTotal) &&
      tokenTotal === inputTokens + outputTokens,
    'histograms[0].value',
    'Expected the sum of the input and output token counts.',
  );
  matchAttributes(histograms[0].attributes, 'histograms[0]', modelIdentity);
  return report(diagnostics);
}

function readBundle(args) {
  if (args.length > 1) {
    throw new Error('Expected at most one local JSON path.');
  }
  return JSON.parse(readFileSync(args[0] ?? new URL('./complete.json', import.meta.url), 'utf8'));
}

if (import.meta.main) {
  let bundle;
  let inputError;
  try {
    bundle = readBundle(process.argv.slice(2));
  } catch {
    inputError = { path: '$', message: 'Expected one readable local JSON fixture or no argument.' };
  }
  const result = inputError ? report([inputError]) : verifyTelemetryStructure(bundle);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = inputError ? 2 : Number(!result.ok);
}
