import { AGENT_CATALOG, POLICY_SETTING_REFERENCE, POLICY_SCOPE_REFERENCE } from '@ctr/core';
import Link from 'next/link';

const cards = [
  {
    href: '/docs/install',
    title: 'Install',
    description: 'Run the local stack, connect the GitHub App and verify your first review.',
  },
  {
    href: '/docs/configuration',
    title: 'Configuration reference',
    description: 'Every policy setting, default and the six-scope tighten-only order.',
  },
  {
    href: '/docs/agents',
    title: 'Agent catalog',
    description: 'The 30 planned specialist disciplines and their intended review scope.',
  },
  {
    href: '/docs/tech-writer',
    title: 'Tech Writer guide',
    description: 'Scope a project, approve a draft and receive a verified write-back.',
  },
] as const;

export default function DocsIndexPage() {
  return (
    <article className="docs-article">
      <p className="eyebrow">Documentation</p>
      <h1>Install, configure and understand CompleteTech Review.</h1>
      <p className="docs-lead">
        CompleteTech Review's planned review scope spans thirty specialist disciplines. This
        documentation covers the install path, the policy reference, the agent catalog and the
        optional Tech Writer planner.
      </p>

      <div className="docs-card-grid">
        {cards.map((card) => (
          <Link className="docs-card" key={card.href} href={card.href}>
            <h2>{card.title}</h2>
            <p>{card.description}</p>
          </Link>
        ))}
      </div>

      <section className="docs-callout">
        <h2>What is available today</h2>
        <p>
          The monorepo, local stack, policy contracts, evidence model and review pipeline are
          available to run locally. The hosted GitHub App and Marketplace listing are planned for a
          later milestone; the install page labels those steps as planned rather than available.
        </p>
      </section>

      <section>
        <h2>Reference at a glance</h2>
        <dl className="docs-stats">
          <div>
            <dt>Planned specialist disciplines</dt>
            <dd>{AGENT_CATALOG.length}</dd>
          </div>
          <div>
            <dt>Policy settings</dt>
            <dd>{POLICY_SETTING_REFERENCE.length}</dd>
          </div>
          <div>
            <dt>Policy scopes</dt>
            <dd>{POLICY_SCOPE_REFERENCE.length}</dd>
          </div>
        </dl>
      </section>
    </article>
  );
}
