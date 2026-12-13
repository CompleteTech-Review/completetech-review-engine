import { AGENT_CATALOG } from '@ctr/core';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Agent catalog — CompleteTech Review',
  description: 'Explore 30 planned specialist review disciplines and their M1 and M3 scope.',
};

const milestoneGroups = [
  {
    milestone: 'M1',
    title: 'M1 planned vertical slice',
    description: 'These disciplines define the planned scope of the first specialist review slice.',
    agents: AGENT_CATALOG.filter((agent) => agent.milestone === 'M1'),
  },
  {
    milestone: 'M3',
    title: 'M3 planned specialist breadth',
    description: 'These disciplines extend the planned scope to the full 30-discipline catalog.',
    agents: AGENT_CATALOG.filter((agent) => agent.milestone === 'M3'),
  },
] as const;

export default function AgentsPage() {
  return (
    <article className="docs-article">
      <p className="eyebrow">Agent catalog</p>
      <h1>Thirty planned review disciplines.</h1>
      <p className="docs-lead">
        This catalog documents {AGENT_CATALOG.length} planned specialist disciplines. The
        descriptions below explain their intended review scope; a catalog entry does not mean that a
        specialist is available to run.
      </p>

      <section className="docs-callout">
        <h2>Current review path</h2>
        <p>
          The current executable review path is a bounded mock review: a fixed heuristic reviewer
          runs offline and produces a dry-run review payload. It does not execute these specialists
          or publish a GitHub review.
        </p>
        <p>
          Specialist execution remains planned. The intended design uses versioned specialist
          manifests on a shared runtime, with routing for each change and organization-mandatory
          agents that cannot be omitted. The M1 and M3 groups below describe planned scope, not
          production availability.
        </p>
      </section>

      {milestoneGroups.map((group) => (
        <section key={group.milestone} aria-labelledby={`milestone-${group.milestone}`}>
          <div className="docs-section-heading">
            <div>
              <h2 id={`milestone-${group.milestone}`}>{group.title}</h2>
              <p>{group.description}</p>
            </div>
            <span className="badge">{group.agents.length} planned disciplines</span>
          </div>
          <div className="agent-grid">
            {group.agents.map((agent) => {
              const headingId = `agent-${agent.key}`;

              return (
                <article className="agent-card" key={agent.key} aria-labelledby={headingId}>
                  <span className="agent-card__number">
                    {String(agent.number).padStart(2, '0')}
                  </span>
                  <h3 id={headingId}>{agent.name}</h3>
                  <p className="agent-card__discipline">{agent.discipline}</p>
                  <p>{agent.description}</p>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </article>
  );
}
