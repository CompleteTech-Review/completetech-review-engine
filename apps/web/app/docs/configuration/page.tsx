import { POLICY_SCOPE_REFERENCE, POLICY_SETTING_REFERENCE } from '@ctr/core';
import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Configuration — CompleteTech Review',
  description: 'Every policy setting, default and scope in CompleteTech Review.',
};

function formatDefault(value: string | number | boolean | readonly string[] | null): string {
  if (value === null) {
    return 'null (no restriction)';
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? 'none' : value.join(', ');
  }
  return String(value);
}

export default function ConfigurationPage() {
  return (
    <article className="docs-article">
      <p className="eyebrow">Configuration reference</p>
      <h1>Policy, scope by scope.</h1>
      <p className="docs-lead">
        Policy resolves from the platform floor through the organization, repository, workflow,
        agent and request layers. Every later layer may only tighten the effective policy.
      </p>

      <section>
        <h2>Resolution order</h2>
        <table className="docs-table">
          <caption className="sr-only">Policy resolution order</caption>
          <thead>
            <tr>
              <th scope="col">Scope</th>
              <th scope="col">What it covers</th>
            </tr>
          </thead>
          <tbody>
            {POLICY_SCOPE_REFERENCE.map((reference) => (
              <tr key={reference.scope}>
                <td>
                  <code>{reference.scope}</code>
                </td>
                <td>{reference.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2>Policy settings</h2>
        <p>
          These are all of the resolved settings. A lower scope cannot relax a value set by a higher
          scope; it can only make the review stricter.
        </p>
        <table className="docs-table">
          <caption className="sr-only">Policy settings and defaults</caption>
          <thead>
            <tr>
              <th scope="col">Setting</th>
              <th scope="col">Default</th>
              <th scope="col">What it controls</th>
            </tr>
          </thead>
          <tbody>
            {POLICY_SETTING_REFERENCE.map((setting) => (
              <tr key={setting.key}>
                <td>
                  <code>{setting.key}</code>
                  <br />
                  <span className="table-label">{setting.label}</span>
                </td>
                <td>
                  <code>{formatDefault(setting.defaultValue)}</code>
                </td>
                <td>{setting.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="docs-callout">
        <h2>Tighten-only behavior</h2>
        <p>
          A repository or request layer that tries to lower a threshold, remove a mandatory agent or
          widen the provider list is rejected rather than silently ignored. The resolved values and
          their provenance are recorded on the review run.
        </p>
      </section>

      <p>
        The <Link href="/docs/agents">agent catalog</Link> explains what the mandatory agents review
        when policy requires them.
      </p>
    </article>
  );
}
