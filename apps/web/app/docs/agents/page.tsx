import { AGENT_CATALOG } from '@ctr/core';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Agent catalog — CompleteTech Review',
  description: 'The 30 specialist disciplines that review every pull request.',
};

const milestoneGroups = [
  {
    milestone: 'M1',
    title: 'M1 vertical slice',
    description: 'These specialists run end to end in the first production slice.',
    agents: AGENT_CATALOG.filter((agent) => agent.milestone === 'M1'),
  },
  {
    milestone: 'M3',
    title: 'M3 specialist breadth',
    description: 'These specialists extend the same runtime to the full 30-discipline catalog.',
    agents: AGENT_CATALOG.filter((agent) => agent.milestone === 'M3'),
  },
] as const;

export default function AgentsPage() {
  return (
    <article className="docs-article">
      <p className="eyebrow">Agent catalog</p>
      <h1>Thirty disciplines, one review.</h1>
      <p className="docs-lead">
        CompleteTech Review ships exactly {AGENT_CATALOG.length} specialists. Each is a versioned
        manifest on the shared runtime; the router selects the agents that matter for a change while
        organization-mandatory agents cannot be omitted.
      </p>

      {milestoneGroups.map((group) => (
        <section key={group.milestone} aria-labelledby={`milestone-${group.milestone}`}>
          <div className="docs-section-heading">
            <div>
              <h2 id={`milestone-${group.milestone}`}>{group.title}</h2>
              <p>{group.description}</p>
            </div>
            <span className="badge">{group.agents.length} agents</span>
          </div>
          <div className="agent-grid">
            {group.agents.map((agent) => (
              <article className="agent-card" key={agent.key}>
                <span className="agent-card__number">{String(agent.number).padStart(2, '0')}</span>
                <h3>{agent.name}</h3>
                <p className="agent-card__discipline">{agent.discipline}</p>
                <p>{agent.description}</p>
              </article>
            ))}
          </div>
        </section>
      ))}
    </article>
  );
}
