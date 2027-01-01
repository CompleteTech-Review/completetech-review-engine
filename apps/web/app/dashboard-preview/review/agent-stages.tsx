'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './agent-stages.module.css';

export type AgentStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'verifying'
  | 'awaiting_developer'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'blocked';

const statusLabels: Record<AgentStatus, string> = {
  pending: 'Pending',
  queued: 'Queued',
  running: 'Running',
  verifying: 'Verifying',
  awaiting_developer: 'Awaiting developer',
  completed: 'Completed',
  skipped: 'Skipped',
  failed: 'Failed',
  blocked: 'Blocked',
};

const severities = ['blocker', 'high', 'medium', 'low', 'info'] as const;
type Severity = (typeof severities)[number];

type ModelStep = {
  id: string;
  model: string;
  contextMode?: string | null;
  findingCount?: number | null;
  vote?: string | null;
  elapsedMs?: number | null;
  costUsd?: number | null;
};

export type AgentStagesData = {
  /** Supply a stable ID when multiple cards share a display name. */
  id?: string;
  name: string;
  status: AgentStatus;
  findingCount?: number | null;
  unresolvedCount?: number | null;
  severityCounts?: Partial<Record<Severity, number | null>> | null;
  steps: readonly ModelStep[];
};

type AggregateSnapshot = {
  findingCount: number | null | undefined;
  unresolvedCount: number | null | undefined;
  severityCounts: AgentStagesData['severityCounts'];
};

function aggregateChanges(before: AggregateSnapshot, current: AggregateSnapshot) {
  const changes: string[] = [];
  if (before.findingCount !== current.findingCount) {
    changes.push(`Findings ${valueOrUnavailable(current.findingCount)}`);
  }
  if (before.unresolvedCount !== current.unresolvedCount) {
    changes.push(`Unresolved ${valueOrUnavailable(current.unresolvedCount)}`);
  }
  for (const severity of severities) {
    const prior = before.severityCounts?.[severity];
    const next = current.severityCounts?.[severity];
    const wasUnavailable = before.severityCounts === null || before.severityCounts === undefined;
    const isUnavailable = current.severityCounts === null || current.severityCounts === undefined;
    if (prior !== next || wasUnavailable !== isUnavailable) {
      const label = severity.charAt(0).toUpperCase() + severity.slice(1);
      changes.push(`${label} ${valueOrUnavailable(current.severityCounts?.[severity])}`);
    }
  }
  return changes;
}

function valueOrUnavailable(value: string | number | null | undefined) {
  return value === null || value === undefined || value === '' ? 'Not available' : value;
}

type TimelineEntry = {
  id: string;
  label: string;
  results: readonly string[];
};

/** Keep one live region mounted, even when the list is empty. */
export function TimelineStatus({ entries }: { entries: readonly TimelineEntry[] }) {
  const previous = useRef<Map<string, readonly string[]> | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const before = previous.current;
    const current = new Map(entries.map(({ id, results }) => [id, results]));
    previous.current = current;
    if (!before) return;

    const changes: string[] = [];
    for (const { id, label, results } of entries) {
      const prior = before.get(id) ?? [];
      const added = results.filter((result) => !prior.includes(result));
      if (added.length) changes.push(`${label} — ${added.join(', ')}.`);
    }
    if (changes.length) {
      setMessage(changes.join(' '));
    } else if (
      [...before].some(([id, results]) => results.length > (current.get(id)?.length ?? 0))
    ) {
      // Clear withdrawn results so reporting the same value again changes the text.
      setMessage('');
    }
  }, [entries]);

  return (
    <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </p>
  );
}

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 20,
});

function stepResults(step: ModelStep) {
  const results: string[] = [];
  if (step.findingCount !== null && step.findingCount !== undefined) {
    results.push(`Findings ${step.findingCount}`);
  }
  if (step.vote) results.push(`Vote ${step.vote}`);
  if (step.elapsedMs !== null && step.elapsedMs !== undefined) {
    results.push(`Elapsed ${step.elapsedMs} ms`);
  }
  if (step.costUsd !== null && step.costUsd !== undefined) {
    results.push(`Cost ${dollars.format(step.costUsd)}`);
  }
  return results;
}

/** Present supplied data only. The caller owns data access and updates. */
export function AgentStages({ agent }: { agent: AgentStagesData }) {
  const identifier = agent.id ? ` (${agent.id})` : '';
  const priorAggregates = useRef<AggregateSnapshot | null>(null);
  const [aggregateMessage, setAggregateMessage] = useState('');
  useEffect(() => {
    const current: AggregateSnapshot = {
      findingCount: agent.findingCount,
      unresolvedCount: agent.unresolvedCount,
      severityCounts: agent.severityCounts,
    };
    const before = priorAggregates.current;
    priorAggregates.current = current;
    if (!before) return;
    const changes = aggregateChanges(before, current);
    if (changes.length) {
      setAggregateMessage(`${agent.name}${identifier} totals updated: ${changes.join(', ')}.`);
    }
  }, [
    agent.findingCount,
    agent.id,
    agent.name,
    agent.severityCounts,
    agent.unresolvedCount,
    identifier,
  ]);
  return (
    <article className={styles.card}>
      <h2>{agent.name}</h2>
      <p role="status" aria-live="polite" aria-atomic="true" className={styles.status}>
        {agent.name}
        {identifier && <span className="sr-only">{identifier}</span>}: {statusLabels[agent.status]}
        {aggregateMessage && <span className="sr-only"> {aggregateMessage}</span>}
      </p>
      <dl className={styles.metrics}>
        <div>
          <dt>Findings</dt>
          <dd>{valueOrUnavailable(agent.findingCount)}</dd>
        </div>
        <div>
          <dt>Unresolved</dt>
          <dd>{valueOrUnavailable(agent.unresolvedCount)}</dd>
        </div>
      </dl>
      <h3>Severity breakdown</h3>
      {agent.severityCounts === null || agent.severityCounts === undefined ? (
        <p>Severity counts not available.</p>
      ) : (
        <dl className={styles.metrics}>
          {severities.map((severity) => (
            <div key={severity}>
              <dt>{severity.charAt(0).toUpperCase() + severity.slice(1)}</dt>
              <dd>{valueOrUnavailable(agent.severityCounts?.[severity])}</dd>
            </div>
          ))}
        </dl>
      )}
      <h3>Model steps</h3>
      <TimelineStatus
        key={agent.id ?? agent.name}
        entries={agent.steps.map((step) => ({
          id: step.id,
          label: `${agent.name}${identifier}, ${step.model} (${step.id})`,
          results: stepResults(step),
        }))}
      />
      {agent.steps.length === 0 ? (
        <p>No model steps yet.</p>
      ) : (
        <ol className={styles.timeline}>
          {agent.steps.map((step) => (
            <li key={step.id}>
              <h4>{step.model}</h4>
              <dl className={styles.metrics}>
                <div>
                  <dt>Context mode</dt>
                  <dd>{valueOrUnavailable(step.contextMode)}</dd>
                </div>
                <div>
                  <dt>Findings</dt>
                  <dd>{valueOrUnavailable(step.findingCount)}</dd>
                </div>
                <div>
                  <dt>Vote</dt>
                  <dd>{valueOrUnavailable(step.vote)}</dd>
                </div>
                <div>
                  <dt>Elapsed</dt>
                  <dd>
                    {step.elapsedMs === null || step.elapsedMs === undefined
                      ? 'Not available'
                      : `${step.elapsedMs} ms`}
                  </dd>
                </div>
                <div>
                  <dt>Cost</dt>
                  <dd>
                    {step.costUsd === null || step.costUsd === undefined
                      ? 'Not available'
                      : dollars.format(step.costUsd)}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}
